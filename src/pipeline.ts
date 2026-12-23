import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attribute, dedupe, DEFAULT_WINDOWS, type Conversion, type Event } from './attribution.ts';
import { Identity } from './identity.ts';
import { Log, recover } from './log.ts';
import { applyPolicy, hashedIds, hasher, loadKey, loadPolicies, policyFor, type Policy, type Withdrawal } from './privacy.ts';
import { normaliseEmail, normalisePhone, validateEvent } from './schema.ts';
import { HOUR, type Channel, type IdKind, type StoredEvent } from './types.ts';

export const DEDUP_WINDOW = 48 * HOUR;
export const MAX_BATCH = 1000;

export interface BatchResult {
  accepted: number;
  duplicates: number; // same channel sent it again; not stored
  matched_across_channels: number; // browser and server copies; counted once later
  dropped_by_policy: number;
  rejected: { index: number; errors: string[] }[];
}

/** Everything one request changed. Written as a single line, so it is all or nothing. */
export interface BatchRecord {
  source: string;
  channel: Channel;
  received: number;
  key?: string;
  bodyHash?: string;
  result: BatchResult;
  drift: Record<string, number>;
  events: StoredEvent[];
  withdrawals: Withdrawal[];
}

export class Conflict extends Error {}

export class Pipeline {
  dataDir: string;
  records: BatchRecord[];
  truncatedBytes: number;
  private log: Log;
  private hash: ReturnType<typeof hasher>;
  private policies: Map<string, Policy>;
  private seen = new Map<string, { time: number; channel: Channel }[]>();
  private keys = new Map<string, BatchRecord>();

  constructor(dataDir: string, options: { durable?: boolean; key?: Buffer; policies?: Map<string, Policy> } = {}) {
    mkdirSync(dataDir, { recursive: true });
    this.dataDir = dataDir;
    this.hash = hasher(options.key ?? loadKey(dataDir));
    this.policies = options.policies ?? loadPolicies();
    const path = join(dataDir, 'events.log');
    const recovered = recover<BatchRecord>(path);
    this.records = recovered.records;
    this.truncatedBytes = recovered.truncatedBytes;
    this.log = new Log(path, options.durable ?? true);
    this.reindex();
  }

  private reindex(): void {
    this.seen.clear();
    this.keys.clear();
    for (const record of this.records) this.index(record);
  }

  private index(record: BatchRecord): void {
    if (record.key) this.keys.set(record.key, record);
    for (const e of record.events) this.remember(this.seen, e);
  }

  private remember(into: Pipeline['seen'], e: StoredEvent): void {
    const k = `${e.name}|${e.id}`;
    const list = into.get(k);
    if (list) list.push({ time: e.time, channel: e.channel });
    else into.set(k, [{ time: e.time, channel: e.channel }]);
  }

  ingest(input: { channel: Channel; source: string; events: unknown[]; idempotencyKey?: string; rawBody?: string; now: number }): BatchResult {
    const { channel, source, now } = input;
    const key = input.idempotencyKey ? this.hash('idem', `${source}|${channel}|${input.idempotencyKey}`) : undefined;
    const bodyHash = key ? this.hash('body', input.rawBody ?? JSON.stringify(input.events)) : undefined;
    const earlier = key ? this.keys.get(key) : undefined;
    if (earlier) {
      if (earlier.bodyHash !== bodyHash) throw new Conflict('idempotency key was already used with a different body');
      return earlier.result;
    }

    const result: BatchResult = { accepted: 0, duplicates: 0, matched_across_channels: 0, dropped_by_policy: 0, rejected: [] };
    const record: BatchRecord = { source, channel, received: now, key, bodyHash, result, drift: {}, events: [], withdrawals: [] };
    const inBatch: Pipeline['seen'] = new Map(); // not added to the index until the write succeeds

    input.events.forEach((raw, index) => {
      const { event, errors, unknownFields } = validateEvent(raw, now);
      for (const field of unknownFields) record.drift[field] = (record.drift[field] ?? 0) + 1;
      if (!event) return void result.rejected.push({ index, errors });

      const policy = policyFor(this.policies, event.region);
      const { stored, withdrawal } = applyPolicy(event, { source, channel, received: now }, policy, this.hash);
      if (withdrawal) record.withdrawals.push(withdrawal);
      if (!stored) return void result.dropped_by_policy++;

      const k = `${stored.name}|${stored.id}`;
      const near = [...(this.seen.get(k) ?? []), ...(inBatch.get(k) ?? [])].filter((s) => Math.abs(s.time - stored.time) <= DEDUP_WINDOW);
      if (near.some((s) => s.channel === channel)) return void result.duplicates++;
      if (near.length) result.matched_across_channels++;
      result.accepted++;
      record.events.push(stored);
      this.remember(inBatch, stored);
    });

    this.log.append(record); // on disk before the caller hears "accepted"
    this.records.push(record);
    this.index(record);
    return result;
  }

  eventId(senderId: string): string {
    return this.hash('event', senderId);
  }

  /** Current view: unexpired, deduplicated, with consent withdrawals applied. */
  view(now: number): { events: Event[]; identity: Identity } {
    const stored: StoredEvent[] = [];
    const withdrawals: Withdrawal[] = [];
    for (const r of this.records) {
      for (const e of r.events) if (e.expires > now) stored.push(e);
      for (const w of r.withdrawals) if (w.expires > now) withdrawals.push(w);
    }
    const events = dedupe(stored, DEDUP_WINDOW);
    const identity = new Identity();
    for (const item of [...events, ...withdrawals]) identity.link(item.ids);

    // A person's latest explicit choice wins.
    const granted = new Map<string, number>();
    for (const e of stored) {
      if (e.consent !== 'granted' || !e.ids.length) continue;
      const person = identity.find(e.ids[0]!);
      granted.set(person, Math.max(e.time, granted.get(person) ?? 0));
    }
    const refused = new Set<string>();
    for (const w of withdrawals) {
      const person = identity.find(w.ids[0]!);
      if (w.time >= (granted.get(person) ?? 0)) refused.add(person);
    }
    return { events: events.map((e) => (e.ids.length && refused.has(identity.find(e.ids[0]!)) ? { ...e, attributable: false } : e)), identity };
  }

  conversions(now: number, windows = DEFAULT_WINDOWS): Conversion[] {
    const { events, identity } = this.view(now);
    return attribute(events, identity, windows);
  }

  /** Writes the derived attribution table. Deletion and expiry call this again. */
  writeDerived(now: number): void {
    const dir = join(this.dataDir, 'derived');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'conversions.json'), JSON.stringify(this.conversions(now)), { mode: 0o600 });
  }

  /** Removes a person's events from the log, the indexes and the derived table. */
  deleteUser(user: Partial<Record<IdKind, string>>, now: number): { removedEvents: number } {
    const clean = {
      anon_id: user.anon_id,
      email: user.email === undefined ? undefined : (normaliseEmail(user.email) ?? undefined),
      phone: user.phone === undefined ? undefined : (normalisePhone(user.phone) ?? undefined),
    };
    const targets = new Set(hashedIds({ user: clean }, ['anon_id', 'email', 'phone'], this.hash));
    // Grow the set until no event links it to a new identifier.
    const all = this.records.flatMap((r) => [...r.events, ...r.withdrawals]);
    for (let before = -1; before !== targets.size; ) {
      before = targets.size;
      for (const item of all) if (item.ids.some((id) => targets.has(id))) for (const id of item.ids) targets.add(id);
    }
    const keep = (item: { ids: string[] }) => !item.ids.some((id) => targets.has(id));

    // A deleted server event's anonymous browser twin has no ids, so find it by event id.
    const gone = new Set<string>();
    for (const item of this.records.flatMap((r) => r.events)) if (!keep(item)) gone.add(`${item.name}|${item.id}`);
    return { removedEvents: this.compact((e) => keep(e) && !gone.has(`${e.name}|${e.id}`), keep, now) };
  }

  /** Physically removes expired data. */
  sweep(now: number): { removedEvents: number } {
    const expired = this.records.some((r) => [...r.events, ...r.withdrawals].some((item) => item.expires <= now));
    if (!expired) return { removedEvents: 0 }; // rewriting the whole log is not free
    return { removedEvents: this.compact((e) => e.expires > now, (w) => w.expires > now, now) };
  }

  private compact(keepEvent: (e: StoredEvent) => boolean, keepWithdrawal: (w: Withdrawal) => boolean, now: number): number {
    let removed = 0;
    // Batch records stay, even when empty, so a retried request cannot bring data back.
    const next = this.records.map((r) => {
      const events = r.events.filter(keepEvent);
      removed += r.events.length - events.length;
      return { ...r, events, withdrawals: r.withdrawals.filter(keepWithdrawal) };
    });
    this.log.rewrite(next);
    this.records = next;
    this.reindex();
    this.writeDerived(now);
    return removed;
  }

  close(): void {
    this.log.close();
  }
}
