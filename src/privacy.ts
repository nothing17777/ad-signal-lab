import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAY, type Channel, type Consent, type IdKind, type IncomingEvent, type StoredEvent } from './types.ts';

export interface Policy {
  region: string;
  note: string;
  consent_model: 'opt_in' | 'opt_out';
  without_consent: 'drop' | 'anonymous';
  allowed_identifiers: IdKind[];
  retention_days: number;
}

export function loadPolicies(dir = join(import.meta.dirname, '..', 'policies')): Map<string, Policy> {
  const policies = new Map<string, Policy>();
  for (const file of readdirSync(dir)) {
    // "._x.json" files appear on some external drives; they are not policies.
    if (!file.endsWith('.json') || file.startsWith('.')) continue;
    const p = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Policy;
    const ok =
      typeof p.region === 'string' &&
      ['opt_in', 'opt_out'].includes(p.consent_model) &&
      ['drop', 'anonymous'].includes(p.without_consent) &&
      Array.isArray(p.allowed_identifiers) &&
      p.retention_days > 0;
    if (!ok) throw new Error(`invalid policy file: ${file}`);
    policies.set(p.region, p);
  }
  return policies;
}

/** Unknown regions get the strictest example policy rather than the loosest. */
export function policyFor(policies: Map<string, Policy>, region: string): Policy {
  const policy = policies.get(region) ?? policies.get('eu');
  if (!policy) throw new Error('no "eu" fallback policy');
  return policy;
}

/**
 * A plain SHA-256 of an email can be reversed by hashing a list of known addresses.
 * A keyed hash needs the key as well. It is still pseudonymisation, not anonymisation.
 */
export function hasher(key: Buffer): (kind: string, value: string) => string {
  return (kind, value) => `${kind}:${createHmac('sha256', key).update(`${kind}\0${value}`).digest('hex').slice(0, 32)}`;
}

export function loadKey(dataDir: string, fromEnv = process.env.HASH_KEY): Buffer {
  if (fromEnv) return Buffer.from(fromEnv, 'utf8');
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, 'hash.key');
  if (!existsSync(path)) writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' });
  return readFileSync(path);
}

export const permits = (policy: Policy, consent: Consent): boolean =>
  policy.consent_model === 'opt_in' ? consent === 'granted' : consent !== 'denied';

export function hashedIds(event: Pick<IncomingEvent, 'user'>, kinds: IdKind[], hash: ReturnType<typeof hasher>): string[] {
  return kinds.flatMap((kind) => {
    const value = event.user[kind];
    return value === undefined ? [] : [hash(kind, value)];
  });
}

/** Records that someone refused, so earlier events of theirs stop being used. */
export interface Withdrawal {
  ids: string[];
  time: number;
  expires: number;
}

export interface PrivacyResult {
  stored?: StoredEvent; // absent when policy says the event may not be kept
  withdrawal?: Withdrawal;
}

export function applyPolicy(
  event: IncomingEvent,
  meta: { source: string; channel: Channel; received: number },
  policy: Policy,
  hash: ReturnType<typeof hasher>,
): PrivacyResult {
  const expires = event.time + policy.retention_days * DAY;
  if (expires <= meta.received) return {};

  const allowed = permits(policy, event.consent);
  const ids = hashedIds(event, policy.allowed_identifiers, hash);
  const result: PrivacyResult = {};
  if (event.consent === 'denied' && ids.length) result.withdrawal = { ids, time: event.time, expires };
  if (!allowed && policy.without_consent === 'drop') return result;

  result.stored = {
    id: hash('event', event.event_id),
    name: event.name,
    time: event.time,
    received: meta.received,
    source: meta.source,
    channel: meta.channel,
    region: event.region,
    consent: event.consent,
    ids: allowed ? ids : [],
    campaign: event.campaign,
    value_cents: event.value_cents,
    attributable: allowed,
    expires,
  };
  return result;
}
