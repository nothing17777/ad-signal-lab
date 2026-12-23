import { attribute } from './attribution.ts';
import { FAULT_MONITOR, FAULTS, simulateFeeds, SOURCES, type Fault } from './feedsim.ts';
import { Identity } from './identity.ts';
import { estimateLift, type Lift } from './incrementality.ts';
import { boundedTotals, DEFAULT_REPORT, noisyReport, type ReportConfig } from './reporting.ts';
import type { Conversion } from './attribution.ts';
import { dedupe } from './attribution.ts';
import { loadPolicies, permits } from './privacy.ts';
import { alerts, healthByHour, MONITORS, type HourHealth, type Monitor, type Rule } from './quality.ts';
import { intBelow, mulberry32 } from './random.ts';
import { CAMPAIGNS, generate, toEvents, type Person } from './synth.ts';
import { DEDUP_WINDOW } from './pipeline.ts';

// The measurements behind the README. Scripts print them; tests check their direction.

const campaignIds = CAMPAIGNS.map((c) => c.id as string);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function study(seed: number, users: number): { people: Person[]; conversions: Conversion[] } {
  const { feed, people } = generate(seed, users);
  const events = dedupe(toEvents(feed, loadPolicies()), DEDUP_WINDOW);
  const identity = new Identity();
  for (const e of events) identity.link(e.ids);
  return { people, conversions: attribute(events, identity) };
}

export interface PrivacyRow {
  epsilon: number;
  countError: number; // mean |released - exact| / exact over campaigns and trials
  valueError: number;
  suppressed: number; // share of cells withheld
}

/** Error against exact attributed totals. Trials do not spend budget: the data is synthetic. */
export function privacySweep(conversions: Conversion[], epsilons: number[], trials: number, seed = 7) {
  const exact = boundedTotals(conversions, { ...DEFAULT_REPORT, campaigns: campaignIds, epsilon: 1, maxConversionsPerPerson: Infinity, maxValueDollars: Infinity });
  const bounded = boundedTotals(conversions, { ...DEFAULT_REPORT, campaigns: campaignIds, epsilon: 1 });
  const bias = (key: 'count' | 'value') => mean(campaignIds.map((c) => Math.abs(bounded.get(c)![key] - exact.get(c)![key]) / exact.get(c)![key]));
  const rand = intBelow(mulberry32(seed)); // seeded so the README table reproduces
  const rows: PrivacyRow[] = epsilons.map((epsilon) => {
    const config: ReportConfig = { ...DEFAULT_REPORT, campaigns: campaignIds, epsilon };
    const countErrors: number[] = [];
    const valueErrors: number[] = [];
    let suppressed = 0;
    for (let i = 0; i < trials; i++) {
      for (const row of noisyReport(conversions, config, rand)) {
        if (row.count === null) {
          suppressed++;
          continue;
        }
        const truth = exact.get(row.campaign)!;
        countErrors.push(Math.abs(row.count - truth.count) / truth.count);
        valueErrors.push(Math.abs(row.valueDollars! - truth.value) / truth.value);
      }
    }
    return { epsilon, countError: mean(countErrors), valueError: mean(valueErrors), suppressed: suppressed / (trials * campaignIds.length) };
  });
  return { exact, bias: { count: bias('count'), value: bias('value') }, rows };
}

export interface CampaignLift extends Lift {
  campaign: string;
  attributed: number; // people with a purchase credited by last click or view
  trueIncremental: number; // known from the generator
}

export function liftStudy(seed: number, users: number): CampaignLift[] {
  const { people, conversions } = study(seed, users);
  const policies = loadPolicies();
  // Only people we may measure. Consent is independent of the random split, so the split stays fair.
  const measurable = people.filter((p) => permits(policies.get(p.region)!, p.consent));
  return campaignIds.map((campaign) => {
    const mine = measurable.filter((p) => p.campaign === campaign);
    const arm = (holdout: boolean) => {
      const group = mine.filter((p) => p.holdout === holdout);
      return { users: group.length, converters: group.filter((p) => p.converted).length };
    };
    return {
      campaign,
      // Counted per person, like the holdout comparison, so repeat purchases do not inflate it.
      attributed: new Set(conversions.filter((c) => c.campaign === campaign).map((c) => c.person)).size,
      trueIncremental: mine.filter((p) => p.causedByAd).length,
      ...estimateLift(arm(false), arm(true)),
    };
  });
}

export const STUDY_DAYS = 14;

export interface Scenario {
  fault: Fault;
  source: string;
  startHour: number;
  rows: HourHealth[];
}

/** For each seed: one healthy run, and every fault on every source. */
export function* scenarios(seed: number): Generator<{ healthy: Map<string, HourHealth[]> } | Scenario> {
  yield { healthy: healthByHour(simulateFeeds(seed, STUDY_DAYS), STUDY_DAYS * 24 - 1) };
  const random = mulberry32(seed ^ 0x5eed);
  for (const fault of FAULTS) {
    for (const source of SOURCES) {
      const startHour = 8 * 24 + Math.floor(random() * 4 * 24);
      const obs = simulateFeeds(seed, STUDY_DAYS, { fault, source: source.name, startHour });
      yield { fault, source: source.name, startHour, rows: healthByHour(obs, STUDY_DAYS * 24 - 1).get(source.name)! };
    }
  }
}

export const DETECT_WITHIN = 48;

export interface Score {
  detected: number;
  faults: number;
  delays: number[]; // hours from fault start to the end of the hour that alerted
  falseAlarms: number;
  sourceDays: number;
}

/** Scores several candidate rules for one monitor in a single pass over the simulations. */
export function evaluate(seeds: number[], rules: Record<Monitor, Rule[]>): Record<Monitor, Score[]> {
  const empty = (): Score => ({ detected: 0, faults: 0, delays: [], falseAlarms: 0, sourceDays: 0 });
  const out = Object.fromEntries(MONITORS.map((m) => [m, rules[m].map(empty)])) as Record<Monitor, Score[]>;
  for (const seed of seeds) {
    for (const scenario of scenarios(seed)) {
      for (const monitor of MONITORS) {
        rules[monitor].forEach((rule, i) => {
          const score = out[monitor][i]!;
          if ('healthy' in scenario) {
            for (const rows of scenario.healthy.values()) {
              // The first week only builds the baseline, so it is not counted.
              score.falseAlarms += alerts(rows, monitor, rule).filter((h) => h >= 7 * 24).length;
              score.sourceDays += STUDY_DAYS - 7;
            }
          } else if (FAULT_MONITOR[scenario.fault] === monitor) {
            score.faults++;
            const hit = alerts(scenario.rows, monitor, rule).find((h) => h >= scenario.startHour && h < scenario.startHour + DETECT_WITHIN);
            if (hit !== undefined) {
              score.detected++;
              score.delays.push(hit - scenario.startHour + 1);
            }
          }
        });
      }
    }
  }
  return out;
}
