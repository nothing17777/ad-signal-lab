import { privacySweep, study } from '../src/experiments.ts';

const USERS = 40_000;
const TRIALS = 500;
const { conversions } = study(1, USERS);
const { exact, bias, rows } = privacySweep(conversions, [0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8], TRIALS);
const pct = (x: number) => (Number.isNaN(x) ? 'n/a' : `${(x * 100).toFixed(2)}%`);

console.log(`seed 1, ${USERS} users, ${TRIALS} trials per epsilon`);
console.log('exact attributed conversions:', Object.fromEntries([...exact].map(([c, t]) => [c, t.count])));
console.log(`error from contribution limits alone: count ${pct(bias.count)}, value ${pct(bias.value)}`);
console.log('epsilon  count_error  value_error  suppressed');
for (const r of rows) console.log(`${String(r.epsilon).padEnd(8)} ${pct(r.countError).padEnd(12)} ${pct(r.valueError).padEnd(12)} ${pct(r.suppressed)}`);
