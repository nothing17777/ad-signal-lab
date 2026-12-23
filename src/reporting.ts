import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Conversion } from './attribution.ts';
import { discreteLaplace, type RandomInt } from './noise.ts';

export interface ReportConfig {
  campaigns: string[]; // fixed in advance: deriving the list from data would leak who is in it
  epsilon: number; // total for one report, split between the two statistics
  maxConversionsPerPerson: number;
  maxValueDollars: number;
  minCount: number; // compared with the NOISY count, which costs no extra privacy
}

export const DEFAULT_REPORT: Omit<ReportConfig, 'campaigns' | 'epsilon'> = {
  maxConversionsPerPerson: 1,
  maxValueDollars: 200,
  minCount: 20,
};

export interface Row {
  campaign: string;
  count: number | null; // null when suppressed
  valueDollars: number | null;
}

/** Sums after limiting each person, without noise. Never release this directly. */
export function boundedTotals(conversions: Conversion[], config: ReportConfig): Map<string, { count: number; value: number }> {
  const totals = new Map(config.campaigns.map((c) => [c, { count: 0, value: 0 }]));
  const used = new Map<string, number>();
  // Oldest first, so which conversions survive the limit does not depend on arrival order.
  for (const c of [...conversions].sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1))) {
    const cell = c.campaign ? totals.get(c.campaign) : undefined;
    if (!cell) continue;
    const already = used.get(c.person) ?? 0;
    if (already >= config.maxConversionsPerPerson) continue;
    used.set(c.person, already + 1);
    cell.count++;
    cell.value += Math.min(Math.round(c.value_cents / 100), config.maxValueDollars);
  }
  return totals;
}

/** Adds noise calibrated to what one person can change across the whole report. */
export function noisyReport(conversions: Conversion[], config: ReportConfig, rand?: RandomInt): Row[] {
  if (!(config.epsilon >= 0.001 && config.epsilon <= 100)) throw new RangeError('epsilon must be between 0.001 and 100');
  // epsilon/2 per statistic, in thousandths so the noise scale is an exact fraction.
  const half = Math.floor((config.epsilon * 1000) / 2);
  if (half < 1) throw new RangeError('epsilon too small to split');
  const countSensitivity = config.maxConversionsPerPerson;
  const valueSensitivity = config.maxConversionsPerPerson * config.maxValueDollars;
  return [...boundedTotals(conversions, config)].map(([campaign, cell]) => {
    const count = cell.count + discreteLaplace(countSensitivity * 1000, half, rand);
    const value = cell.value + discreteLaplace(valueSensitivity * 1000, half, rand);
    if (count < config.minCount) return { campaign, count: null, valueDollars: null };
    return { campaign, count, valueDollars: Math.max(0, value) };
  });
}

/** Sequential composition: the epsilons of all releases on the same data add up. */
export class Budget {
  total: number;
  spent = 0;
  private path: string | undefined;

  constructor(total: number, path?: string) {
    this.total = total;
    this.path = path;
    if (path && existsSync(path)) this.spent = (JSON.parse(readFileSync(path, 'utf8')) as { spent: number }).spent;
  }

  get remaining(): number {
    return Math.max(0, this.total - this.spent);
  }

  /** Records the spend before any result exists, so a crash wastes budget instead of leaking. */
  spend(epsilon: number): void {
    if (!(epsilon > 0)) throw new RangeError('epsilon must be positive');
    if (this.spent + epsilon > this.total + 1e-9) throw new BudgetExhausted(`privacy budget exhausted: ${this.remaining.toFixed(3)} left`);
    this.spent += epsilon;
    if (!this.path) return;
    writeFileSync(`${this.path}.tmp`, JSON.stringify({ spent: this.spent }), { flush: true });
    renameSync(`${this.path}.tmp`, this.path);
  }
}

export class BudgetExhausted extends Error {}

export function release(conversions: Conversion[], config: ReportConfig, budget: Budget, rand?: RandomInt): Row[] {
  budget.spend(config.epsilon);
  return noisyReport(conversions, config, rand);
}
