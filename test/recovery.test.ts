import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Log, recover } from '../src/log.ts';
import { Pipeline } from '../src/pipeline.ts';
import { event, post, startServer, tempDir } from './helpers.ts';

test('a half-written last line is cut off and appending continues', (t) => {
  const path = join(tempDir(t), 'a.log');
  const log = new Log(path);
  log.append({ n: 1 });
  log.close();
  appendFileSync(path, '1234abcd {"n":');
  assert.deepEqual(recover(path), { records: [{ n: 1 }], truncatedBytes: 14 });
  const again = new Log(path);
  again.append({ n: 2 });
  again.close();
  assert.equal(recover(path).records.length, 2);
});

test('damage in the middle stops the start instead of dropping data', (t) => {
  const path = join(tempDir(t), 'a.log');
  const log = new Log(path);
  log.append({ n: 1 });
  log.append({ n: 2 });
  log.close();
  const before = readFileSync(path, 'utf8').replace('"n":1', '"n":7');
  writeFileSync(path, before);
  assert.throws(() => recover(path), /corrupt/);
  assert.equal(readFileSync(path, 'utf8'), before, 'file left untouched for inspection');
});

test('records larger than one read chunk survive', (t) => {
  const path = join(tempDir(t), 'a.log');
  const log = new Log(path);
  log.append({ text: 'é'.repeat(1_500_000) });
  log.append({ n: 2 });
  log.close();
  assert.equal(recover(path).records.length, 2);
});

test('every acknowledged batch survives SIGKILL during load', async (t) => {
  const dir = tempDir(t);
  const server = await startServer(dir);
  t.after(server.stop);
  const acknowledged: string[] = [];
  let stopped = false;
  const sender = async (worker: number) => {
    for (let i = 0; !stopped; i++) {
      const key = `w${worker}-${i}`;
      const events = Array.from({ length: 20 }, (_, j) => event({ event_id: `${key}-${j}`, time: Date.now() }));
      try {
        const res = await post(server.url, '/v1/events/server', { source: 'shop-server', events }, { 'idempotency-key': key });
        if (res.status === 200) acknowledged.push(...events.map((e) => e.event_id as string));
      } catch {
        return; // the server is gone
      }
    }
  };
  const senders = [0, 1, 2, 3].map(sender);
  while (acknowledged.length < 1000) await new Promise((r) => setTimeout(r, 5));
  await server.stop();
  stopped = true;
  await Promise.all(senders);

  const pipeline = new Pipeline(dir, { durable: false });
  t.after(() => pipeline.close());
  const stored = new Set(pipeline.records.flatMap((r) => r.events.map((e) => e.id)));
  const missing = acknowledged.filter((id) => !stored.has(pipeline.eventId(id)));
  assert.deepEqual(missing, []);
  assert.ok(pipeline.records.every((r) => r.events.length === 20), 'no half batches');
});
