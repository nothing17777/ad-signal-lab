import assert from 'node:assert/strict';
import test from 'node:test';
import { causedPerDollar, market, PRICES, runWeek } from '../src/game.ts';
import { estimateLift } from '../src/incrementality.ts';
import { loadPolicies } from '../src/privacy.ts';

const spend = [3000, 3000, 3000, 3000];

test('the budget game credits the wrong campaign, and the holdout points to the right one', () => {
  const policies = loadPolicies();
  const campaigns = market(0);
  const weeks = [1, 2, 3, 4].map((seed) => runWeek(seed, campaigns, spend, 0.3, policies));
  const total = (i: number, f: (r: ReturnType<typeof runWeek>[number]) => number) => weeks.reduce((s, w) => s + f(w[i]!), 0);
  const best = (xs: number[]) => xs.indexOf(Math.max(...xs));
  const credited = campaigns.map((_, i) => total(i, (r) => r.credited));
  const estimates = campaigns.map((_, i) =>
    estimateLift(
      { users: total(i, (r) => r.treated.users), converters: total(i, (r) => r.treated.converters) },
      { users: total(i, (r) => r.held.users), converters: total(i, (r) => r.held.converters) },
    ),
  );
  const truth = campaigns.map((c, i) => causedPerDollar(c, PRICES[i]!));
  assert.ok(best(credited) < 2, 'retargeting or search gets the credit');
  assert.ok(best(truth) >= 2);
  assert.ok(best(estimates.map((e) => e.incremental)) >= 2);
  estimates.forEach((e, i) => assert.ok(e.low - 60 < total(i, (r) => r.caused) && total(i, (r) => r.caused) < e.high + 60));
});

test('new markets differ and an unfunded campaign reports nothing', () => {
  assert.notDeepEqual(market(5), market(6));
  const [first] = runWeek(1, market(5), [0, 1000, 1000, 1000], 0.2, loadPolicies());
  assert.deepEqual(first, { credited: 0, caused: 0, treated: { users: 0, converters: 0 }, held: { users: 0, converters: 0 } });
});
