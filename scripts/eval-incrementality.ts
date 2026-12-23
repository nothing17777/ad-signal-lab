import { liftStudy } from '../src/experiments.ts';
import { CAMPAIGNS } from '../src/synth.ts';

const USERS = 100_000;
const SEEDS = 30;
const studies = Array.from({ length: SEEDS }, (_, i) => liftStudy(i + 1, USERS));

console.log(`${USERS} users per seed, seeds 1-${SEEDS}, means per seed (converters)`);
console.log('campaign          attributed  true_incr  estimated  attributed/true  CI_covers_truth  CI_includes_zero');
for (const [i, { id }] of CAMPAIGNS.entries()) {
  const rows = studies.map((s) => s[i]!);
  const avg = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
  const covers = rows.filter((r) => r.low <= r.trueIncremental && r.trueIncremental <= r.high).length;
  const zero = rows.filter((r) => r.low <= 0 && r.high >= 0).length;
  console.log(
    `${id.padEnd(17)} ${avg((r) => r.attributed).toFixed(0).padEnd(11)} ${avg((r) => r.trueIncremental).toFixed(0).padEnd(10)} ` +
      `${avg((r) => r.incremental).toFixed(0).padEnd(10)} ${(avg((r) => r.attributed) / avg((r) => r.trueIncremental)).toFixed(1).padEnd(16)} ` +
      `${`${covers}/${SEEDS}`.padEnd(16)} ${zero}/${SEEDS}`,
  );
}
