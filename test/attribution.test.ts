import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attribute, attributeBruteForce, dedupe, type Event, type Windows } from '../src/attribution.ts';
import { Identity } from '../src/identity.ts';
import { intBelow, mulberry32 } from '../src/random.ts';
import { DAY } from '../src/types.ts';

const base = { attributable: true, source: 's', channel: 'server' } as const;
const run = (events: Event[], windows?: Windows) => {
  const identity = new Identity();
  for (const e of events) identity.link(e.ids);
  return attribute(events, identity, windows);
};

test('a click beats a newer view, and windows include their edge', () => {
  const touch = (id: string, name: 'ad_click' | 'ad_view', time: number): Event => ({ ...base, id, name, time, ids: ['u'], campaign: `cmp_${id}` });
  const buy = (time: number): Event => ({ ...base, id: 'p', name: 'purchase', time, ids: ['u'] });
  const events = [touch('click', 'ad_click', 0), touch('view', 'ad_view', 7 * DAY)];
  assert.equal(run([...events, buy(7 * DAY)])[0]!.campaign, 'cmp_click');
  assert.equal(run([...events, buy(7 * DAY + 1)])[0]!.campaign, 'cmp_view');
  assert.equal(run([...events, buy(8 * DAY + 1)])[0]!.campaign, null);
});

test('matches the brute-force reference on 3000 random inputs', () => {
  const rand = intBelow(mulberry32(11));
  const names = ['ad_view', 'ad_click', 'purchase', 'page_view'] as const;
  let credited = 0;
  for (let round = 0; round < 3000; round++) {
    // Few users, few time values: ties, shared identifiers and window edges are common.
    const windows = { click: rand(8), view: rand(4) };
    const events: Event[] = Array.from({ length: rand(20) }, (_, i) => ({
      ...base,
      id: `e${i}`,
      name: names[rand(4)]!,
      time: rand(12),
      ids: rand(10) === 0 ? [] : rand(5) === 0 ? [`u${rand(5)}`, `u${rand(5)}`] : [`u${rand(5)}`],
      campaign: `cmp_${rand(3)}`,
      attributable: rand(8) !== 0,
    }));
    const fast = run(events, windows).map(({ id, campaign, touch }) => ({ id, campaign, touch }));
    assert.deepEqual(fast, attributeBruteForce(events, windows), `round ${round}`);
    credited += fast.filter((c) => c.touch).length;
  }
  assert.ok(credited > 1000, 'the inputs exercise attribution');
});

test('dedupe gives the same clusters for any order', () => {
  const random = mulberry32(5);
  for (let round = 0; round < 200; round++) {
    const events: Event[] = Array.from({ length: 12 }, () => ({
      ...base,
      id: `e${Math.floor(random() * 3)}`,
      name: 'purchase',
      time: Math.floor(random() * 20),
      ids: [],
      channel: random() < 0.5 ? 'browser' : 'server',
    }));
    const key = (list: Event[]) => dedupe(list, 4).map((e) => `${e.id}@${e.time}`).sort();
    assert.deepEqual(key([...events].sort(() => random() - 0.5)), key(events));
  }
});
