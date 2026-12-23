export const EVENT_NAMES = ['ad_view', 'ad_click', 'page_view', 'add_to_cart', 'purchase'] as const;
export type EventName = (typeof EVENT_NAMES)[number];
export type Channel = 'browser' | 'server';
export type Consent = 'granted' | 'denied' | 'unknown';
export type IdKind = 'anon_id' | 'email' | 'phone';

/** An event that passed validation. It still holds raw identifiers, so it must never be stored. */
export interface IncomingEvent {
  event_id: string;
  name: EventName;
  time: number; // epoch milliseconds
  region: string;
  consent: Consent;
  user: Partial<Record<IdKind, string>>;
  campaign?: string;
  value_cents?: number;
}

/** The only event shape that reaches disk: identifiers are keyed hashes. */
export interface StoredEvent {
  id: string; // hash of the sender's event_id
  name: EventName;
  time: number;
  received: number;
  source: string;
  channel: Channel;
  region: string;
  consent: Consent;
  ids: string[];
  campaign?: string;
  value_cents?: number;
  attributable: boolean;
  expires: number;
}

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
