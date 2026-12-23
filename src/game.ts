import { attribute, DEDUP_WINDOW, dedupe } from './attribution.ts';
import type { Policy } from './consent.ts';
import { permits } from './consent.ts';
import { Identity } from './identity.ts';
import type { Arm } from './incrementality.ts';
import { mulberry32 } from './random.ts';
import { CAMPAIGNS, generate, STUDY_START, toEvents, type Campaign } from './synth.ts';

// One week of the budget game on the dashboard, using the same simulator, attribution and holdout as the studies.

export const PRICES = [0.6, 0.5, 0.2, 0.15]; // dollars to reach one person, chosen for the game

/** The first market is the README's. Later ones scale each true effect, so last game's answer does not carry over. */
export function market(seed: number): Campaign[] {
  if (seed === 0) return CAMPAIGNS.map((c) => ({ ...c }));
  const random = mulberry32(seed);
  return CAMPAIGNS.map((c) => ({ ...c, lift: c.lift * (0.15 + 2.6 * random() ** 1.3) }));
}

export interface WeekResult {
  credited: number; // people whose purchase was credited to the campaign
  caused: number; // people who bought only because of the ad
  treated: Arm;
  held: Arm;
}

/** Only people who may be measured are counted, as in liftStudy. */
export function runWeek(seed: number, campaigns: Campaign[], spend: number[], holdout: number, policies: Map<string, Policy>): WeekResult[] {
  const people = spend.map((s, i) => Math.round(s / PRICES[i]!));
  const { feed, people: all } = generate(seed, 0, STUDY_START, { people, holdout, campaigns });
  const events = dedupe(toEvents(feed, policies), DEDUP_WINDOW);
  const identity = new Identity();
  for (const e of events) identity.link(e.ids);
  const conversions = attribute(events, identity);
  return campaigns.map((c) => {
    const mine = all.filter((p) => p.campaign === c.id && permits(policies.get(p.region)!, p.consent));
    const arm = (held: boolean): Arm => {
      const group = mine.filter((p) => p.holdout === held);
      return { users: group.length, converters: group.filter((p) => p.converted).length };
    };
    return {
      credited: new Set(conversions.filter((v) => v.campaign === c.id).map((v) => v.person)).size,
      caused: mine.filter((p) => p.causedByAd).length,
      treated: arm(false),
      held: arm(true),
    };
  });
}

/** Extra sales one dollar buys on average, before the share held out. */
export const causedPerDollar = (c: Campaign, price: number) => (c.lift * c.exposure) / price;
