import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server.ts';
import { event, NOW, post, testPipeline } from './helpers.ts';

test('HTTP API: status codes, errors, reports, deletion and health', async (t) => {
  const server = createApp(testPipeline(t), { now: () => NOW, log: () => {}, budget: 1 });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const batch = { source: 'shop-server', events: [event()] };

  assert.equal((await post(url, '/v1/events/server', batch, { 'idempotency-key': 'k' })).status, 200);
  assert.equal((await post(url, '/v1/events/server', { ...batch, events: [event()] }, { 'idempotency-key': 'k' })).status, 409);
  assert.equal((await post(url, '/v1/events/server', 'not json')).body.error, 'body is not valid JSON');
  assert.equal((await post(url, '/v1/events/server', { source: 'shop-server', events: [] })).status, 400);
  assert.equal((await post(url, '/v1/events/server', 'x'.repeat(1_100_000))).status, 413);
  assert.equal((await post(url, '/v1/unknown', {})).status, 404);

  assert.equal((await post(url, '/v1/reports', { epsilon: 'all' })).status, 400);
  assert.equal((await post(url, '/v1/reports', { epsilon: 0.6 })).body.rows.length, 4);
  assert.equal((await post(url, '/v1/reports', { epsilon: 0.6 })).status, 429);

  assert.equal((await post(url, '/v1/users/delete', { user: { email: 'typo' } })).status, 400);
  assert.equal((await post(url, '/v1/users/delete', { user: { anon_id: 'anon-1' } })).body.removedEvents, 1);
  const health = await (await fetch(`${url}/v1/health`)).json();
  assert.ok((health as any).sources);
});
