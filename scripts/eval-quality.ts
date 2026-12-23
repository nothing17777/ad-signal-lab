import { DETECT_WITHIN, evaluate, type Score } from '../src/experiments.ts';
import { median, MONITORS, RULES, type Monitor, type Rule } from '../src/quality.ts';

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const TUNING = range(1, 20);
const REPORTING = range(101, 160);

const THRESHOLDS: Record<Monitor, number[]> = {
  volume: [0.4, 0.5, 0.6, 0.7, 0.8, 0.9],
  duplicates: [0.1, 0.15, 0.2, 0.3, 0.4],
  lateness: [10, 20, 30, 60, 120],
  match: [0.2, 0.25, 0.3, 0.35, 0.4, 0.5],
  schema: [0.05, 0.1, 0.2, 0.3],
};
const grid = Object.fromEntries(MONITORS.map((m) => [m, THRESHOLDS[m].flatMap((threshold) => [1, 2, 3].map((hours) => ({ threshold, hours })))])) as Record<Monitor, Rule[]>;

const rate = (s: Score) => s.detected / s.faults;
const falsePerDay = (s: Score) => s.falseAlarms / s.sourceDays;
const worst = (s: Score) => (s.delays.length ? Math.max(...s.delays) : Infinity);

const tuned = evaluate(TUNING, grid);
const chosen = {} as Record<Monitor, Rule>;
console.log('tuning on seeds 1-20 (goal: detect >= 95% with median delay <= 3 h, then fewest false alarms)');
for (const m of MONITORS) {
  const candidates = grid[m].map((rule, i) => ({ rule, score: tuned[m][i]! }));
  const good = candidates.filter((c) => rate(c.score) >= 0.95 && median(c.score.delays) <= 3);
  const best = (good.length ? good : candidates).sort(
    (a, b) => (good.length ? 0 : rate(b.score) - rate(a.score)) || falsePerDay(a.score) - falsePerDay(b.score) || median(a.score.delays) - median(b.score.delays) || worst(a.score) - worst(b.score),
  )[0]!;
  chosen[m] = best.rule;
  console.log(`  ${m.padEnd(11)} threshold=${best.rule.threshold} hours=${best.rule.hours}`);
}
const drift = MONITORS.filter((m) => chosen[m].threshold !== RULES[m].threshold || chosen[m].hours !== RULES[m].hours);
console.log(drift.length ? `WARNING: src/quality.ts RULES differ for: ${drift.join(', ')}` : 'matches RULES in src/quality.ts');

const final = evaluate(REPORTING, Object.fromEntries(MONITORS.map((m) => [m, [RULES[m]]])) as Record<Monitor, Rule[]>);
console.log(`\nreporting on seeds 101-160 (detected = alert within ${DETECT_WITHIN} h of the fault)`);
console.log('monitor     detected   median_h  max_h  false_alarms_per_source_week');
for (const m of MONITORS) {
  const s = final[m][0]!;
  console.log(
    `${m.padEnd(11)} ${`${s.detected}/${s.faults}`.padEnd(10)} ${String(median(s.delays)).padEnd(9)} ${String(worst(s)).padEnd(6)} ${(falsePerDay(s) * 7).toFixed(3)}`,
  );
}
