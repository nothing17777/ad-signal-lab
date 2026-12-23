// Runs synthetic data through the real pipeline and writes what the dashboard replays.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluate, liftStudy, privacySweep, scenarios, STUDY_DAYS } from '../src/experiments.ts';
import { FAULT_MONITOR, type Fault } from '../src/feedsim.ts';
import { MAX_BATCH, Pipeline } from '../src/pipeline.ts';
import { alerts, median, MONITORS, RULES, type Monitor, type Rule } from '../src/quality.ts';
import { intBelow, mulberry32 } from '../src/random.ts';
import { DEFAULT_REPORT, noisyReport } from '../src/reporting.ts';
import { CAMPAIGNS, generate, STUDY_START } from '../src/synth.ts';
import { DAY, HOUR } from '../src/types.ts';

const dir = mkdtempSync(join(tmpdir(), 'adlab-demo-'));
const pipeline = new Pipeline(dir, { durable: false });
const { feed } = generate(1, 40_000);

// Replay in arrival order, one batch per source, channel and hour.
const totals = { received: feed.length, accepted: 0, duplicates: 0, matched_across_channels: 0, dropped_by_policy: 0, rejected: 0 };
const batches = new Map<string, typeof feed>();
for (const item of feed) {
  const key = `${Math.floor(item.received / HOUR)}|${item.source}`;
  const list = batches.get(key) ?? [];
  list.push(item);
  batches.set(key, list);
}
for (const items of batches.values()) {
  for (let i = 0; i < items.length; i += MAX_BATCH) {
    const chunk = items.slice(i, i + MAX_BATCH);
    const r = pipeline.ingest({ channel: chunk[0]!.channel, source: chunk[0]!.source, events: chunk.map((c) => c.raw), now: chunk.at(-1)!.received });
    totals.accepted += r.accepted;
    totals.duplicates += r.duplicates;
    totals.matched_across_channels += r.matched_across_channels;
    totals.dropped_by_policy += r.dropped_by_policy;
    totals.rejected += r.rejected.length;
  }
}
const now = STUDY_START + 21 * DAY;
const { events, identity } = pipeline.view(now);
const conversions = pipeline.conversions(now);
const people = (name: string) => new Set(events.filter((e) => e.name === name && e.ids.length).map((e) => identity.find(e.ids[0]!))).size;
const funnel = {
  stages: (['page_view', 'ad_view', 'ad_click', 'add_to_cart', 'purchase'] as const).map((name) => ({
    name,
    events: events.filter((e) => e.name === name).length,
    people: people(name),
  })),
  attributedClick: conversions.filter((c) => c.touch === 'click').length,
  attributedView: conversions.filter((c) => c.touch === 'view').length,
  unattributed: conversions.filter((c) => !c.touch).length,
  totals,
};
pipeline.close();
rmSync(dir, { recursive: true, force: true });

const epsilons = [0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8];
const sweep = privacySweep(conversions, epsilons, 500);
const rand = intBelow(mulberry32(99));
const campaigns = CAMPAIGNS.map((c) => c.id as string);
const privacy = {
  bias: sweep.bias,
  minCount: DEFAULT_REPORT.minCount,
  exact: campaigns.map((c) => ({ campaign: c, ...sweep.exact.get(c)! })),
  levels: sweep.rows.map((row) => ({ ...row, sample: noisyReport(conversions, { ...DEFAULT_REPORT, campaigns, epsilon: row.epsilon }, rand) })),
};

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const rules = Object.fromEntries(MONITORS.map((m) => [m, [RULES[m]]])) as Record<Monitor, Rule[]>;
const scores = evaluate(range(101, 160), rules);
const shown: Record<Fault, string> = {
  stops: 'partner-crm',
  double_send: 'shop-server',
  time_zone: 'web-shop',
  lost_identifiers: 'shop-server',
  renamed_field: 'partner-crm',
};
const panels = [];
for (const s of scenarios(101)) {
  if ('healthy' in s || shown[s.fault] !== s.source) continue;
  const monitor = FAULT_MONITOR[s.fault];
  const from = 7 * 24;
  panels.push({
    fault: s.fault,
    source: s.source,
    monitor,
    rule: RULES[monitor],
    from,
    to: STUDY_DAYS * 24,
    faultHour: s.startHour,
    alertHour: alerts(s.rows, monitor, RULES[monitor]).find((h) => h >= s.startHour) ?? null,
    scores: s.rows.filter((r) => r.hour >= from).map((r) => Number(r.scores[monitor].toFixed(3))),
  });
}
const health = {
  panels,
  table: MONITORS.map((m) => {
    const s = scores[m][0]!;
    return { monitor: m, detected: s.detected, faults: s.faults, medianHours: median(s.delays), maxHours: Math.max(...s.delays), falsePerWeek: (s.falseAlarms / s.sourceDays) * 7 };
  }),
};

const data = { funnel, privacy, health, lift: liftStudy(1, 100_000) };
writeFileSync(join(import.meta.dirname, '..', 'docs', 'data.js'), `window.LAB_DATA = ${JSON.stringify(data)};\n`);
console.log('wrote docs/data.js');
console.log(funnel);
console.log('exact attributed per campaign', privacy.exact);
console.log('lift', data.lift.map((l) => ({ c: l.campaign, attributed: l.attributed, truth: l.trueIncremental, est: Math.round(l.incremental), low: Math.round(l.low), high: Math.round(l.high) })));
