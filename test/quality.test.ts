import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate, scenarios } from '../src/experiments.ts';
import { alerts, healthByHour, MONITORS, observations, RULES, type Monitor, type Rule } from '../src/quality.ts';
import { HOUR } from '../src/types.ts';
import { event, NOW, testPipeline } from './helpers.ts';

const chosen = Object.fromEntries(MONITORS.map((m) => [m, [RULES[m]]])) as Record<Monitor, Rule[]>;

test('each injected fault is caught, with few false alarms, on seeds not used for tuning', () => {
  const scores = evaluate([501, 502, 503], chosen);
  for (const m of MONITORS) {
    const s = scores[m][0]!;
    assert.ok(s.detected / s.faults >= 0.8, `${m}: ${s.detected}/${s.faults}`);
    assert.ok((s.falseAlarms / s.sourceDays) * 7 < 0.5, `${m} false alarms`);
  }
});

test('simulation covers every fault on every source', () => {
  assert.equal([...scenarios(1)].length, 1 + 5 * 3);
});

test('a partner that stops sending through the real pipeline raises a volume alert', (t) => {
  const p = testPipeline(t);
  const start = NOW - 12 * 24 * HOUR;
  for (let hour = 0; hour < 12 * 24; hour++) {
    const now = start + hour * HOUR;
    const count = hour < 10 * 24 ? 10 : 0;
    const events = Array.from({ length: count }, (_, i) => event({ event_id: `h${hour}-${i}`, time: now - 1000 }));
    if (events.length) p.ingest({ channel: 'server', source: 'partner-crm', events, now });
  }
  const rows = healthByHour(observations(p.records), Math.floor(NOW / HOUR)).get('partner-crm')!;
  const first = alerts(rows, 'volume', RULES.volume)[0]!;
  assert.equal(first - Math.floor((start + 10 * 24 * HOUR) / HOUR), RULES.volume.hours - 1);
});
