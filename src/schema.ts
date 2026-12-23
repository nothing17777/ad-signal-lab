import { EVENT_NAMES, DAY, type Consent, type EventName, type IncomingEvent } from './types.ts';

// Error messages name fields but never repeat values: a value may be an email address.

const EVENT_ID = /^[A-Za-z0-9_.:-]{1,64}$/; // no "@" or "+", so contact details do not fit
const CAMPAIGN = /^cmp_[a-z0-9_]{1,28}$/; // the prefix stops a phone number passing as a campaign
const REGION = /^[a-z]{2}(-[a-z]{2})?$/;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const MAX_FUTURE = DAY;
export const MAX_AGE = 30 * DAY;

const KNOWN_FIELDS = new Set(['event_id', 'name', 'time', 'region', 'consent', 'user', 'campaign', 'value_cents', 'currency']);
const KNOWN_USER_FIELDS = new Set(['anon_id', 'email', 'phone']);

export interface Validation {
  event?: IncomingEvent;
  errors: string[];
  unknownFields: string[];
}

export function normaliseEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/** E.164: "+", country code, digits. We do not guess a country for local numbers. */
export function normalisePhone(raw: string): string | null {
  const phone = raw.replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A field name is also sender-controlled text, so only simple names are kept. */
const safeName = (name: string) => (/^[a-z_]{1,32}$/.test(name) ? name : '<other>');

export function validateEvent(input: unknown, now: number): Validation {
  const errors: string[] = [];
  if (!isObject(input)) return { errors: ['event: must be an object'], unknownFields: [] };
  const unknownFields = Object.keys(input).filter((k) => !KNOWN_FIELDS.has(k)).map(safeName);

  const text = (field: string, pattern: RegExp, rule: string): string => {
    const v = input[field];
    if (typeof v === 'string' && pattern.test(v)) return v;
    errors.push(`${field}: ${v === undefined ? 'is required' : rule}`);
    return '';
  };

  const event_id = text('event_id', EVENT_ID, 'must be 1-64 characters of A-Z a-z 0-9 _ . : -');
  const region = text('region', REGION, 'must look like "eu" or "us-ca"');

  const name = input.name as EventName;
  if (!EVENT_NAMES.includes(name)) errors.push(`name: must be one of ${EVENT_NAMES.join(', ')}`);

  const consent = input.consent as Consent;
  if (!['granted', 'denied', 'unknown'].includes(consent)) errors.push('consent: must be granted, denied or unknown');

  // A time without a zone is ambiguous, so it is refused instead of guessed.
  let time = NaN;
  if (Number.isSafeInteger(input.time)) time = input.time as number;
  else if (typeof input.time === 'string' && ISO_WITH_ZONE.test(input.time)) time = Date.parse(input.time);
  if (Number.isNaN(time)) errors.push('time: must be epoch milliseconds or ISO 8601 with a time zone');
  else if (time > now + MAX_FUTURE) errors.push('time: is more than 1 day in the future');
  else if (time < now - MAX_AGE) errors.push('time: is more than 30 days old');

  const user: IncomingEvent['user'] = {};
  if (input.user !== undefined) {
    if (!isObject(input.user)) errors.push('user: must be an object');
    else {
      const { anon_id, email, phone } = input.user;
      unknownFields.push(...Object.keys(input.user).filter((k) => !KNOWN_USER_FIELDS.has(k)).map((k) => `user.${safeName(k)}`));
      if (anon_id !== undefined) {
        if (typeof anon_id === 'string' && EVENT_ID.test(anon_id)) user.anon_id = anon_id;
        else errors.push('user.anon_id: must be 1-64 characters of A-Z a-z 0-9 _ . : -');
      }
      if (email !== undefined) {
        const clean = typeof email === 'string' ? normaliseEmail(email) : null;
        if (clean) user.email = clean;
        else errors.push('user.email: is not an email address');
      }
      if (phone !== undefined) {
        const clean = typeof phone === 'string' ? normalisePhone(phone) : null;
        if (clean) user.phone = clean;
        else errors.push('user.phone: needs "+" and a country code, 8-15 digits');
      }
    }
  }

  const event: IncomingEvent = { event_id, name, time, region, consent, user };

  if (name === 'ad_view' || name === 'ad_click' || input.campaign !== undefined) {
    event.campaign = text('campaign', CAMPAIGN, 'must look like "cmp_spring_sale"');
  }
  if (name === 'purchase') {
    const v = input.value_cents;
    if (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 1e9) event.value_cents = v as number;
    else errors.push(`value_cents: ${v === undefined ? 'is required' : 'must be a whole number from 0 to 1e9'}`);
    if (input.currency !== 'USD') errors.push('currency: must be "USD" (no conversion is implemented)');
  }

  return errors.length ? { errors, unknownFields } : { event, errors, unknownFields };
}
