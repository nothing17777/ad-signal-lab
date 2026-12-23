import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liftStudy, privacySweep, study } from '../src/experiments.ts';
import { estimateLift } from '../src/incrementality.ts';

test('lift is the difference in rates with a confidence interval', () => {
  const lift = estimateLift({ users: 1000, converters: 120 }, { users: 1000, converters: 100 });
  assert.ok(Math.abs(lift.incremental - 20) < 1e-9);
  assert.ok(lift.low < 0 && lift.high > 20);
  assert.throws(() => estimateLift({ users: 0, converters: 0 }, { users: 1, converters: 0 }), RangeError);
});

test('last-click attribution overstates retargeting; the holdout lands near the truth', () => {
  const [retargeting] = liftStudy(42, 100_000);
  assert.ok(retargeting!.attributed > 4 * retargeting!.trueIncremental);
  assert.ok(Math.abs(retargeting!.incremental - retargeting!.trueIncremental) < 300);
});

test('more epsilon means less error', () => {
  const { rows } = privacySweep(study(2, 8000).conversions, [0.1, 1, 8], 100);
  assert.ok(rows[0]!.countError > rows[1]!.countError && rows[1]!.countError > rows[2]!.countError);
});
