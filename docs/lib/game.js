// Generated from src/game.ts by npm run site. Do not edit.
import { attribute, DEDUP_WINDOW, dedupe } from './attribution.js';

import { permits } from './consent.js';
import { Identity } from './identity.js';

import { mulberry32 } from './random.js';
import { CAMPAIGNS, generate, STUDY_START, toEvents,               } from './synth.js';

// One week of the budget game on the dashboard, using the same simulator, attribution and holdout as the studies.

export const PRICES = [0.6, 0.5, 0.2, 0.15]; // dollars to reach one person, chosen for the game

/** The first market is the README's. Later ones scale each true effect, so last game's answer does not carry over. */
export function market(seed        )             {
  if (seed === 0) return CAMPAIGNS.map((c) => ({ ...c }));
  const random = mulberry32(seed);
  return CAMPAIGNS.map((c) => ({ ...c, lift: c.lift * (0.15 + 2.6 * random() ** 1.3) }));
}








/** Only people who may be measured are counted, as in liftStudy. */
export function runWeek(seed        , campaigns            , spend          , holdout        , policies                     )               {
  const people = spend.map((s, i) => Math.round(s / PRICES[i] ));
  const { feed, people: all } = generate(seed, 0, STUDY_START, { people, holdout, campaigns });
  const events = dedupe(toEvents(feed, policies), DEDUP_WINDOW);
  const identity = new Identity();
  for (const e of events) identity.link(e.ids);
  const conversions = attribute(events, identity);
  return campaigns.map((c) => {
    const mine = all.filter((p) => p.campaign === c.id && permits(policies.get(p.region) , p.consent));
    const arm = (held         )      => {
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
export const causedPerDollar = (c          , price        ) => (c.lift * c.exposure) / price;
