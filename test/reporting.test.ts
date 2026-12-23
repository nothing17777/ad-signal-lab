import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Conversion } from '../src/attribution.ts';
import { discreteLaplace } from '../src/noise.ts';
import { intBelow, mulberry32 } from '../src/random.ts';
import { boundedTotals, Budget, BudgetExhausted, noisyReport, release, type ReportConfig } from '../src/reporting.ts';
import { tempDir } from './helpers.ts';

const config: ReportConfig = { campaigns: ['cmp_a', 'cmp_b'], epsilon: 1, maxConversionsPerPerson: 2, maxValueDollars: 100, minCount: 10 };
const conversion = (person: string, i: number, over: Partial<Conversion> = {}): Conversion => ({
  id: `${person}-${i}`, time: i, value_cents: 5000, person, attributable: true, campaign: 'cmp_a', touch: 'click', ...over,
});

test('noise follows the discrete Laplace distribution', () => {
  const rand = intBelow(mulberry32(1));
  const N = 100_000;
  for (const [t, s] of [[1, 1], [5, 2], [3, 4]] as const) {
    const counts = new Map<number, number>();
    for (let i = 0; i < N; i++) {
      const y = discreteLaplace(t, s, rand);
      counts.set(y, (counts.get(y) ?? 0) + 1);
    }
    const q = Math.exp(-s / t);
    for (let y = -3; y <= 3; y++) {
      const expected = ((1 - q) / (1 + q)) * q ** Math.abs(y);
      const tolerance = 5 * Math.sqrt((expected * (1 - expected)) / N);
      assert.ok(Math.abs((counts.get(y) ?? 0) / N - expected) < tolerance, `scale ${t}/${s}, y=${y}`);
    }
  }
});

test('the default sampler returns integers and rejects bad scales', () => {
  assert.ok(Number.isInteger(discreteLaplace(100, 3)));
  assert.throws(() => discreteLaplace(1.5, 1), RangeError);
});

test('one person cannot add more than the limits to the whole report', () => {
  const heavy = Array.from({ length: 50 }, (_, i) => conversion('whale', i, { value_cents: 10_000_000, campaign: i % 2 ? 'cmp_a' : 'cmp_b' }));
  const totals = [...boundedTotals(heavy, config).values()];
  assert.equal(totals.reduce((a, c) => a + c.count, 0), 2);
  assert.equal(totals.reduce((a, c) => a + c.value, 0), 200);
});

test('every configured campaign is listed and small ones are suppressed', () => {
  const many = Array.from({ length: 500 }, (_, i) => conversion(`p${i}`, i));
  const rows = noisyReport(many, config, intBelow(mulberry32(2)));
  assert.deepEqual(rows.map((r) => r.campaign), ['cmp_a', 'cmp_b']);
  assert.ok(Math.abs(rows[0]!.count! - 500) < 40);
  assert.equal(rows[1]!.count, null);
});

test('the budget is persisted and refuses to overspend', (t) => {
  const path = join(tempDir(t), 'budget.json');
  const budget = new Budget(2, path);
  release([], { ...config, epsilon: 1.5 }, budget);
  const reopened = new Budget(2, path);
  assert.equal(reopened.remaining, 0.5);
  assert.throws(() => release([], config, reopened), BudgetExhausted);
  assert.equal(reopened.spent, 1.5);
  assert.throws(() => reopened.spend(-1), RangeError);
});
