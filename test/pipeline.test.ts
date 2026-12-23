import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEDUP_WINDOW } from '../src/attribution.ts';
import { Conflict } from '../src/pipeline.ts';
import { validateEvent } from '../src/schema.ts';
import { mulberry32 } from '../src/random.ts';
import { HOUR, DAY } from '../src/types.ts';
import { click, event, NOW, tempDir, testPipeline } from './helpers.ts';

const ingest = (p: ReturnType<typeof testPipeline>, events: unknown[], channel: 'browser' | 'server' = 'server', idempotencyKey?: string) =>
  p.ingest({ channel, source: channel === 'browser' ? 'web-shop' : 'shop-server', events, idempotencyKey, now: NOW });

test('validation explains each problem without repeating values', () => {
  const { errors } = validateEvent({ event_id: 'a@b.com', name: 'nope', time: '2026-09-10T10:00:00', user: { email: 'secret-value' } }, NOW);
  for (const field of ['event_id', 'name', 'time', 'region', 'consent', 'user.email']) assert.ok(errors.some((e) => e.startsWith(`${field}:`)), field);
  assert.ok(!errors.join().includes('secret-value') && !errors.join().includes('a@b.com'));
});

test('times need a zone and must be recent', () => {
  const errorsFor = (time: unknown) => validateEvent(event({ time }), NOW).errors;
  assert.deepEqual(errorsFor('2026-09-10T04:00:00-07:00'), []);
  assert.equal(errorsFor('2026-09-10T04:00:00').length, 1);
  assert.equal(errorsFor(NOW + 2 * DAY).length, 1);
  assert.equal(errorsFor(NOW - 31 * DAY).length, 1);
});

test('one bad event does not sink the batch', (t) => {
  const p = testPipeline(t);
  const result = ingest(p, [event(), null, event({ value_cents: -1 }), event({ surprise: 1 })]);
  assert.equal(result.accepted, 2);
  assert.deepEqual(result.rejected.map((r) => r.index), [1, 2]);
  assert.deepEqual(p.records[0]!.drift, { surprise: 1 });
});

test('the same purchase from browser and server counts once, with identifiers merged', (t) => {
  const p = testPipeline(t);
  ingest(p, [event({ event_id: 'order-1', user: { anon_id: 'anon-7' } })], 'browser');
  const second = ingest(p, [event({ event_id: 'order-1', user: { email: 'a@example.test' } })], 'server');
  assert.equal(second.matched_across_channels, 1);
  const conversions = p.conversions(NOW);
  assert.equal(conversions.length, 1);
  assert.equal(p.view(NOW).events[0]!.ids.length, 2);
});

test('dedup needs the same name and id inside the window', (t) => {
  const p = testPipeline(t);
  ingest(p, [event({ event_id: 'x', time: NOW - DEDUP_WINDOW - HOUR - 1 })], 'browser');
  ingest(p, [event({ event_id: 'x', time: NOW - HOUR })], 'server'); // too far apart
  ingest(p, [event({ event_id: 'x', name: 'add_to_cart', value_cents: undefined, time: NOW - HOUR })], 'server'); // other name
  assert.equal(p.view(NOW).events.length, 3);
});

test('retries are not stored twice, within a batch or across batches', (t) => {
  const p = testPipeline(t);
  const e = event();
  assert.equal(ingest(p, [e, e]).duplicates, 1);
  assert.equal(ingest(p, [e]).duplicates, 1);
  assert.equal(p.view(NOW).events.length, 1);
});

test('an idempotency key replays the first answer and refuses a different body', (t) => {
  const p = testPipeline(t);
  const batch = [event(), event()];
  const first = ingest(p, batch, 'server', 'key-1');
  assert.deepEqual(ingest(p, batch, 'server', 'key-1'), first);
  assert.equal(p.records.length, 1);
  assert.throws(() => ingest(p, [event()], 'server', 'key-1'), Conflict);
});

test('arrival order does not change the result', (t) => {
  const random = mulberry32(3);
  const items: { channel: 'browser' | 'server'; e: Record<string, unknown> }[] = [];
  for (let i = 0; i < 40; i++) {
    const user = { anon_id: `u${i}` };
    const time = NOW - 5 * DAY + i * HOUR;
    items.push({ channel: 'browser', e: click({ user, time }) });
    const purchase = event({ user, time: time + HOUR });
    items.push({ channel: 'browser', e: purchase }, { channel: 'server', e: purchase });
  }
  const key = Buffer.from('same key, so hashed ids can be compared');
  const run = (order: typeof items) => {
    const p = testPipeline(t, tempDir(t), key);
    for (const item of order) ingest(p, [item.e], item.channel);
    return p.conversions(NOW).map((c) => `${c.id} ${c.campaign}`).sort();
  };
  const shuffled = [...items].sort(() => random() - 0.5);
  assert.deepEqual(run(shuffled), run(items));
  assert.equal(run(items).length, 40);
});
