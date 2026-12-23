import type { Identity } from './identity.ts';
import { DAY, HOUR, type StoredEvent } from './types.ts';

export type Event = Pick<StoredEvent, 'id' | 'name' | 'time' | 'ids' | 'campaign' | 'value_cents' | 'attributable' | 'source' | 'channel'>;

/** Copies of one event further apart than this are treated as different events. */
export const DEDUP_WINDOW = 48 * HOUR;

export interface Windows {
  click: number;
  view: number;
}

export const DEFAULT_WINDOWS: Windows = { click: 7 * DAY, view: DAY };

export interface Conversion {
  id: string;
  time: number;
  value_cents: number;
  person: string;
  attributable: boolean;
  campaign: string | null;
  touch: 'click' | 'view' | null;
}

/**
 * Merges copies of one event (same name and id within the window). The result does
 * not depend on arrival order, because copies are sorted by event time first.
 */
export function dedupe<T extends Event>(events: T[], window: number): T[] {
  const groups = new Map<string, T[]>();
  for (const e of events) {
    const k = `${e.name}|${e.id}`;
    const group = groups.get(k);
    if (group) group.push(e);
    else groups.set(k, [e]);
  }
  const out: T[] = [];
  for (const group of groups.values()) {
    // Ties prefer the server copy: the advertiser's own records are less often altered.
    group.sort((a, b) => a.time - b.time || b.channel.localeCompare(a.channel));
    let current: T | undefined;
    for (const e of group) {
      if (!current || e.time - current.time > window) {
        current = { ...e };
        out.push(current);
        continue;
      }
      current.ids = [...new Set([...current.ids, ...e.ids])];
      current.attributable &&= e.attributable;
      current.campaign ??= e.campaign;
    }
  }
  return out;
}

/** Later touch wins; equal times are settled by id so the answer is repeatable. */
const later = (a: Event, b: Event | undefined) => !b || a.time > b.time || (a.time === b.time && a.id > b.id);

/** Index of the first touch after `time`, by binary search. */
function upperBound(touches: Event[], time: number): number {
  let lo = 0;
  let hi = touches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (touches[mid]!.time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Last click inside the click window, otherwise last view inside the view window. */
export function attribute(events: Event[], identity: Identity, windows: Windows = DEFAULT_WINDOWS): Conversion[] {
  const clicks = new Map<string, Event[]>();
  const views = new Map<string, Event[]>();
  const purchases: Event[] = [];
  for (const e of events) {
    if (e.name === 'purchase') purchases.push(e);
    const by = e.name === 'ad_click' ? clicks : e.name === 'ad_view' ? views : null;
    if (!by || !e.attributable || !e.ids.length) continue;
    const person = identity.find(e.ids[0]!);
    const list = by.get(person);
    if (list) list.push(e);
    else by.set(person, [e]);
  }
  for (const by of [clicks, views]) for (const list of by.values()) list.sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1));

  const latest = (list: Event[] | undefined, time: number, window: number) => {
    if (!list) return undefined;
    const touch = list[upperBound(list, time) - 1];
    return touch && time - touch.time <= window ? touch : undefined;
  };

  return purchases.map((p) => {
    // An event with no identifier cannot be joined to anyone, so it stands alone.
    const person = p.ids.length ? identity.find(p.ids[0]!) : `anon:${p.id}`;
    const click = p.attributable ? latest(clicks.get(person), p.time, windows.click) : undefined;
    const view = p.attributable && !click ? latest(views.get(person), p.time, windows.view) : undefined;
    return {
      id: p.id,
      time: p.time,
      value_cents: p.value_cents ?? 0,
      person,
      attributable: p.attributable,
      campaign: (click ?? view)?.campaign ?? null,
      touch: click ? 'click' : view ? 'view' : null,
    };
  });
}

/** Deliberately naive version used to check `attribute`: no sorting, search or union-find. */
export function attributeBruteForce(events: Event[], windows: Windows = DEFAULT_WINDOWS): Pick<Conversion, 'id' | 'campaign' | 'touch'>[] {
  return events
    .filter((p) => p.name === 'purchase')
    .map((p) => {
      const mine = new Set(p.ids);
      for (let before = -1; before !== mine.size; ) {
        before = mine.size;
        for (const e of events) if (e.ids.some((id) => mine.has(id))) for (const id of e.ids) mine.add(id);
      }
      let click: Event | undefined;
      let view: Event | undefined;
      for (const t of events) {
        if (!p.attributable || !t.attributable || t.time > p.time || !t.ids.some((id) => mine.has(id))) continue;
        if (t.name === 'ad_click' && p.time - t.time <= windows.click && later(t, click)) click = t;
        if (t.name === 'ad_view' && p.time - t.time <= windows.view && later(t, view)) view = t;
      }
      const win = click ?? view;
      return { id: p.id, campaign: win?.campaign ?? null, touch: click ? 'click' : view ? 'view' : null };
    });
}
