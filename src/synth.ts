import type { Event } from './attribution.ts';
import { permits, type Policy } from './consent.ts';
import { exponential, mulberry32 } from './random.ts';
import { DAY, HOUR, type Channel, type Consent, type EventName } from './types.ts';

export const STUDY_START = Date.parse('2026-09-01T00:00:00Z');
export const HOLDOUT_SHARE = 0.2;

/** `base` is the chance of buying anyway; `lift` is what seeing the ad adds. These are the ground truth. */
export const CAMPAIGNS = [
  { id: 'cmp_retargeting', base: 0.24, lift: 0.02, exposure: 0.85, click: 0.3 },
  { id: 'cmp_search', base: 0.18, lift: 0.015, exposure: 0.7, click: 0.45 },
  { id: 'cmp_video', base: 0.05, lift: 0.02, exposure: 0.75, click: 0.02 },
  { id: 'cmp_prospecting', base: 0.02, lift: 0.015, exposure: 0.6, click: 0.08 },
] as const;

export interface FeedItem {
  received: number;
  channel: Channel;
  source: string;
  raw: Record<string, unknown>;
}

export interface Person {
  campaign: string;
  holdout: boolean;
  region: string;
  consent: Consent;
  converted: boolean;
  causedByAd: boolean; // would not have bought without it: known only because data is synthetic
}

export interface Dataset {
  feed: FeedItem[]; // sorted by arrival
  people: Person[];
}

export interface Campaign {
  id: string;
  base: number;
  lift: number;
  exposure: number;
  click: number;
}

/** Overrides for the budget game: how many people each campaign reaches, and its true effect. */
export interface Plan {
  people: number[];
  holdout: number;
  campaigns: Campaign[];
}

export function generate(seed: number, users: number, start = STUDY_START, plan?: Plan): Dataset {
  const assigned = plan?.people.flatMap((n, i) => Array<Campaign>(n).fill(plan.campaigns[i]!));
  const random = mulberry32(seed);
  const chance = (p: number) => random() < p;
  const feed: FeedItem[] = [];
  const people: Person[] = [];
  let nextId = 0;

  const send = (name: EventName, time: number, channel: Channel, raw: Record<string, unknown>, eventId = `ev${seed}-${nextId++}`) => {
    const source = channel === 'browser' ? 'web-shop' : 'shop-server';
    // Most events arrive in seconds; a few sit in a queue for hours.
    const delay = chance(0.02) ? HOUR + random() * 20 * HOUR : exponential(random, 40_000);
    const item: FeedItem = { received: Math.round(time + delay), channel, source, raw: { event_id: eventId, name, time: Math.round(time), ...raw } };
    feed.push(item);
    if (chance(0.02)) feed.push({ ...item, received: item.received + 5_000 }); // client retry
    if (chance(0.003)) feed.push({ ...item, raw: { ...item.raw, name: 'purchse' } }); // malformed
    return eventId;
  };

  for (let i = 0; i < (assigned?.length ?? users); i++) {
    const campaign = assigned?.[i] ?? CAMPAIGNS[i % CAMPAIGNS.length]!;
    const holdout = chance(plan?.holdout ?? HOLDOUT_SHARE);
    const r = random();
    const region = r < 0.3 ? 'eu' : r < 0.55 ? 'us-ca' : 'us';
    const c = random();
    const consent: Consent = c < 0.82 ? 'granted' : c < 0.9 ? 'denied' : 'unknown';
    // Keen shoppers both buy more and see more ads. Randomisation is what removes this bias.
    const keen = chance(0.5);
    const base = campaign.base * (keen ? 1.5 : 0.5);
    const exposed = !holdout && chance(campaign.exposure * (keen ? 1.15 : 0.85));
    const u = random();
    const converted = u < base + (exposed ? campaign.lift : 0);
    const causedByAd = converted && u >= base;
    people.push({ campaign: campaign.id, holdout, region, consent, converted, causedByAd });

    const anon_id = `anon-${seed}-${i}`;
    const email = `user${seed}.${i}@example.test`;
    const loggedIn = chance(0.7);
    const who = { region, consent, user: loggedIn ? { anon_id, email } : { anon_id } };
    const arrive = start + random() * 7 * DAY;
    send('page_view', arrive, 'browser', who);

    const adTime = arrive + random() * DAY;
    if (exposed) {
      const views = 1 + Math.floor(random() * 3);
      for (let v = 0; v < views; v++) send('ad_view', adTime + v * HOUR, 'browser', { ...who, campaign: campaign.id });
      // A click is more likely from someone about to buy, which flatters click attribution.
      if (chance(campaign.click * (converted ? 1.6 : 0.6))) send('ad_click', adTime + 3 * HOUR, 'browser', { ...who, campaign: campaign.id });
    }
    if (chance(converted ? 0.8 : 0.1)) send('add_to_cart', adTime + 4 * HOUR, 'browser', who);
    if (!converted) continue;

    // Purchases caused by an ad follow it; the others happen whenever they were going to.
    const when = causedByAd ? adTime + 3 * HOUR + exponential(random, DAY) : adTime + 3 * HOUR + random() * 6 * DAY;
    const serverUser = chance(0.75) ? { anon_id, email } : { email: email.toUpperCase() };
    const buy = (at: number) => {
      const value = { value_cents: 500 + Math.round(exponential(random, 4000)), currency: 'USD' };
      const eventId = send('purchase', at, 'server', { region, consent, user: serverUser, ...value });
      if (chance(0.85)) send('purchase', at + 500, 'browser', { ...who, ...value }, eventId); // the rest are blocked
    };
    buy(when);
    if (chance(0.2)) buy(when + DAY + random() * 2 * DAY); // repeat buyers make contribution limits matter
  }
  feed.sort((a, b) => a.received - b.received);
  return { feed, people };
}

/**
 * The same consent rules as the pipeline, applied in memory, for experiments that
 * need many datasets. Identifiers are not hashed because nothing is written.
 */
export function toEvents(feed: FeedItem[], policies: Map<string, Policy>): Event[] {
  const out: Event[] = [];
  for (const { raw, channel, source } of feed) {
    if (raw.name === 'purchse') continue;
    const policy = policies.get(raw.region as string)!;
    const allowed = permits(policy, raw.consent as Consent);
    if (!allowed && policy.without_consent === 'drop') continue;
    const user = raw.user as { anon_id?: string; email?: string };
    const ids = [user.anon_id, user.email?.toLowerCase()].filter((v): v is string => v !== undefined);
    out.push({
      id: raw.event_id as string,
      name: raw.name as EventName,
      time: raw.time as number,
      ids: allowed ? ids : [],
      campaign: raw.campaign as string | undefined,
      value_cents: raw.value_cents as number | undefined,
      attributable: allowed,
      source,
      channel,
    });
  }
  return out;
}
