import type { BatchRecord } from './pipeline.ts';
import { HOUR } from './types.ts';

/** One hour of one source, by the time we received the data. */
export interface HourStats {
  events: number; // everything the source sent
  duplicates: number;
  drifted: number; // unknown fields or rejected events
  lags: number[]; // received minus event time, ms
  conversions: number;
  matched: number; // conversions whose identifier was already seen in a browser event
}

export const emptyHour = (): HourStats => ({ events: 0, duplicates: 0, drifted: 0, lags: [], conversions: 0, matched: 0 });

export type Observations = Map<string, Map<number, HourStats>>;

export function observations(records: BatchRecord[]): Observations {
  const out: Observations = new Map();
  const browserIds = new Set<string>();
  for (const r of records) {
    const hour = Math.floor(r.received / HOUR);
    const hours = out.get(r.source) ?? new Map<number, HourStats>();
    out.set(r.source, hours);
    const stats = hours.get(hour) ?? emptyHour();
    hours.set(hour, stats);
    const { accepted, duplicates, dropped_by_policy, rejected } = r.result;
    stats.events += accepted + duplicates + dropped_by_policy + rejected.length;
    stats.duplicates += duplicates;
    stats.drifted += Math.min(rejected.length + Math.max(0, ...Object.values(r.drift)), accepted + duplicates + dropped_by_policy + rejected.length);
    for (const e of r.events) {
      stats.lags.push(e.received - e.time);
      if (r.channel === 'browser') for (const id of e.ids) browserIds.add(id);
      if (e.name === 'purchase') {
        stats.conversions++;
        if (e.ids.some((id) => browserIds.has(id))) stats.matched++;
      }
    }
  }
  return out;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export const MONITORS = ['volume', 'duplicates', 'lateness', 'match', 'schema'] as const;
export type Monitor = (typeof MONITORS)[number];

export interface HourHealth {
  hour: number;
  events: number;
  duplicateRate: number;
  medianLagMinutes: number;
  matchRate: number | null;
  driftRate: number;
  /** How far each measure is from normal. A monitor fires when its score exceeds its threshold. */
  scores: Record<Monitor, number>;
}

export const BASELINE_DAYS = 7;

const ratio = (a: number, b: number) => (b ? a / b : 0);

/**
 * Scores each hour against the same hour of the previous week (daily cycles are
 * normal). Hours with no data still get a row: silence is what a dead feed looks like.
 */
export function healthByHour(obs: Observations, lastHour?: number): Map<string, HourHealth[]> {
  const out = new Map<string, HourHealth[]>();
  const last = lastHour ?? Math.max(...[...obs.values()].flatMap((h) => [...h.keys()]));
  for (const [source, hours] of obs) {
    const first = Math.min(...hours.keys());
    const rows: HourHealth[] = [];
    for (let hour = first; hour <= last; hour++) {
      const s = hours.get(hour) ?? emptyHour();
      const past: HourStats[] = [];
      for (let d = 1; d <= BASELINE_DAYS; d++) if (hour - 24 * d >= first) past.push(hours.get(hour - 24 * d) ?? emptyHour());
      const usual = median(past.map((p) => p.events));
      const usualLag = median(past.filter((p) => p.lags.length).map((p) => median(p.lags)));
      const usualMatch = median(past.filter((p) => p.conversions).map((p) => ratio(p.matched, p.conversions)));
      const lag = median(s.lags);
      const matchRate = s.conversions ? s.matched / s.conversions : null;
      const ready = past.length >= 3;
      // Rates from a handful of events are mostly chance, so small hours score zero.
      const enough = ready && s.events >= 5;
      rows.push({
        hour,
        events: s.events,
        duplicateRate: ratio(s.duplicates, s.events),
        medianLagMinutes: lag / 60_000,
        matchRate,
        driftRate: ratio(s.drifted, s.events),
        scores: {
          volume: ready && usual >= 5 ? 1 - s.events / usual : 0,
          duplicates: enough ? s.duplicates / s.events : 0,
          lateness: enough && s.lags.length ? Math.abs(lag - usualLag) / 60_000 : 0,
          match: enough && s.conversions >= 5 ? usualMatch - matchRate! : 0,
          schema: enough ? s.drifted / s.events : 0,
        },
      });
    }
    out.set(source, rows);
  }
  return out;
}

export interface Rule {
  threshold: number;
  hours: number; // consecutive hours over the threshold before alerting
}

/** Chosen by scripts/eval-quality.ts on the tuning seeds. */
export const RULES: Record<Monitor, Rule> = {
  volume: { threshold: 0.8, hours: 2 },
  duplicates: { threshold: 0.2, hours: 2 },
  lateness: { threshold: 120, hours: 1 },
  match: { threshold: 0.35, hours: 3 },
  schema: { threshold: 0.2, hours: 1 },
};

/** Hours at which a new alert starts (not every hour it stays on). */
export function alerts(rows: HourHealth[], monitor: Monitor, rule: Rule): number[] {
  const out: number[] = [];
  let run = 0;
  for (const row of rows) {
    run = row.scores[monitor] > rule.threshold ? run + 1 : 0;
    if (run === rule.hours) out.push(row.hour);
  }
  return out;
}
