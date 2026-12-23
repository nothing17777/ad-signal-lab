import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { hasher } from '../src/privacy.ts';
import { DAY, HOUR } from '../src/types.ts';
import { allText, click, event, NOW, post, startServer, tempDir, testPipeline } from './helpers.ts';

const send = (p: ReturnType<typeof testPipeline>, events: unknown[], now = NOW) =>
  p.ingest({ channel: 'server', source: 'shop-server', events, now });

test('hashes depend on the key and the kind of identifier', () => {
  const a = hasher(Buffer.from('one'));
  assert.equal(a('email', 'x@example.test'), a('email', 'x@example.test'));
  assert.notEqual(a('email', 'x@example.test'), hasher(Buffer.from('two'))('email', 'x@example.test'));
  assert.notEqual(a('email', '1'), a('phone', '1'));
});

test('raw email and phone never reach disk, responses or logs', async (t) => {
  const dir = tempDir(t);
  const server = await startServer(dir);
  t.after(server.stop);
  const planted = ['Planted.Person@Secret-Domain.test', 'planted.person@secret-domain.test', '+1 (415) 555-0199', '+14155550199', '4155550199', '555-0199'];
  const [email, , phone] = planted as [string, string, string];
  const user = { email, phone, anon_id: 'anon-9' };
  const time = Date.now() - 1000;
  const good = event({ user, time });
  const responses = [
    await post(server.url, '/v1/events/server', { source: 'shop-server', events: [good] }, { 'idempotency-key': email }),
    // Contact details in the wrong places, which must be refused or dropped.
    await post(server.url, '/v1/events/server', {
      source: 'shop-server',
      events: [
        event({ time, event_id: email }),
        event({ time, name: email }),
        event({ time, campaign: phone }),
        event({ time, region: email, consent: phone }),
        event({ time, user: { email: `${email} ${phone}`, phone: email } }),
        event({ time, [email]: phone, user: { anon_id: email, [phone]: email } }),
        event({ time: email }),
      ],
    }),
    await post(server.url, '/v1/events/server', `{"source":"shop-server","events":[{"email":"${email}" ${phone}`),
    await post(server.url, '/v1/events/server', { source: email, events: [good] }),
    await post(server.url, `/v1/nope?email=${encodeURIComponent(email)}`, {}),
    await post(server.url, '/v1/users/delete', { user: { email: `${email} x` } }),
  ];
  assert.equal(responses[0]!.body.accepted, 1);
  assert.equal(responses[2]!.status, 400);

  const searchable = (allText(dir) + server.output() + JSON.stringify(responses)).toLowerCase();
  assert.ok(searchable.includes('shop-server'), 'the search is looking at real output');
  for (const value of planted) assert.ok(!searchable.includes(value.toLowerCase()), `found ${value}`);
});

test('policies differ by region', (t) => {
  const p = testPipeline(t);
  const user = { anon_id: 'a', phone: '+14155550100' };
  const result = send(p, [
    event({ region: 'eu', consent: 'unknown', user }),
    event({ region: 'eu', consent: 'granted', user }),
    event({ region: 'us-ca', consent: 'denied', user }),
    event({ region: 'br', consent: 'unknown', user }), // no policy file: strictest rules
  ]);
  assert.equal(result.dropped_by_policy, 2);
  const [eu, ca] = p.records[0]!.events;
  assert.equal(eu!.ids.length, 1, 'eu example does not keep phone');
  assert.deepEqual([ca!.ids.length, ca!.attributable], [0, false]);
});

test('withdrawing consent stops attribution of earlier events, until granted again', (t) => {
  const p = testPipeline(t);
  const user = { anon_id: 'w' };
  send(p, [click({ region: 'eu', user, time: NOW - 3 * HOUR }), event({ region: 'eu', user, time: NOW - 2 * HOUR })]);
  assert.equal(p.conversions(NOW)[0]!.campaign, 'cmp_search');
  send(p, [click({ region: 'eu', consent: 'denied', user, time: NOW - HOUR })]);
  assert.equal(p.conversions(NOW)[0]!.campaign, null);
  send(p, [click({ region: 'eu', user, time: NOW - 60_000 })]);
  assert.equal(p.conversions(NOW)[0]!.campaign, 'cmp_search');
});

test('retention removes expired events from the log itself', (t) => {
  const p = testPipeline(t);
  send(p, [event({ region: 'eu' }), event({ region: 'us' })]);
  const later = NOW + 31 * DAY; // past the eu example (30 days), not the us one (90)
  assert.equal(p.view(later).events.length, 1);
  assert.equal(p.sweep(later).removedEvents, 1);
  assert.equal(readFileSync(join(p.dataDir, 'events.log'), 'utf8').includes('"region":"eu"'), false);
});

test('deleting a user reaches linked identifiers, the log and the derived table', (t) => {
  const p = testPipeline(t);
  const email = 'gone@example.test';
  send(p, [
    click({ user: { anon_id: 'g1' }, time: NOW - 2 * HOUR }),
    event({ event_id: 'o1', user: { anon_id: 'g1', email } }),
    event({ event_id: 'keep', user: { anon_id: 'other' } }),
  ]);
  // The anonymous browser copy of o1 carries no identifier but must go too.
  p.ingest({ channel: 'browser', source: 'web-shop', now: NOW, events: [event({ event_id: 'o1', region: 'us', consent: 'unknown', user: {} })] });
  p.writeDerived(NOW);
  const gonePerson = p.conversions(NOW).find((c) => c.campaign === 'cmp_search')!;

  assert.equal(p.deleteUser({ email: 'GONE@example.test ' }, NOW).removedEvents, 3);
  assert.equal(p.view(NOW).events.length, 1);
  const files = allText(p.dataDir);
  assert.ok(!files.includes(gonePerson.id) && !files.includes(gonePerson.person));

  // A retried request after deletion must not bring the data back.
  const reopened = testPipeline(t, p.dataDir);
  assert.equal(reopened.view(NOW).events.length, 1);
});
