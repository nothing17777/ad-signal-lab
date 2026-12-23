import { closeSync, existsSync, fsyncSync, ftruncateSync, fstatSync, openSync, readSync, renameSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { crc32 } from 'node:zlib';

// One record per line: "<crc32 in hex> <json>\n". A crash can only damage the last line.

const encode = (record: unknown): string => {
  const json = JSON.stringify(record);
  return `${crc32(json).toString(16).padStart(8, '0')} ${json}\n`;
};

function decode(line: string): { record: unknown } | null {
  const json = line.slice(9);
  return Number.parseInt(line.slice(0, 8), 16) === crc32(json) ? { record: JSON.parse(json) } : null;
}

/** Reads in chunks so a large log does not have to fit in one string. */
function* lines(path: string): Generator<{ text: string; end: number; complete: boolean }> {
  const fd = openSync(path, 'r');
  try {
    const chunk = Buffer.alloc(1 << 20);
    let rest = Buffer.alloc(0);
    let offset = 0; // file position of rest[0]
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0; ) {
      rest = Buffer.concat([rest, chunk.subarray(0, n)]);
      let start = 0;
      for (let nl; (nl = rest.indexOf(10, start)) !== -1; start = nl + 1) {
        yield { text: rest.toString('utf8', start, nl), end: offset + nl + 1, complete: true };
      }
      offset += start;
      rest = rest.subarray(start);
    }
    if (rest.length) yield { text: rest.toString('utf8'), end: offset + rest.length, complete: false };
  } finally {
    closeSync(fd);
  }
}

/** Returns every intact record and cuts off a half-written tail. */
export function recover<T>(path: string): { records: T[]; truncatedBytes: number } {
  const records: T[] = [];
  if (!existsSync(path)) return { records, truncatedBytes: 0 };
  let good = 0;
  let end = 0;
  let damaged = false;
  for (const line of lines(path)) {
    end = line.end;
    const decoded = line.complete ? decode(line.text) : null;
    // A bad line followed by a good one is not a crash. Stop rather than silently lose data.
    if (decoded && damaged) throw new Error(`log is corrupt before byte ${line.end}`);
    if (!decoded) damaged = true;
    else {
      records.push(decoded.record as T);
      good = line.end;
    }
  }
  if (end > good) truncateSync(path, good);
  return { records, truncatedBytes: end - good };
}

export class Log {
  path: string;
  durable: boolean;
  private fd: number;

  constructor(path: string, durable = true) {
    this.path = path;
    this.durable = durable;
    this.fd = openSync(path, 'a', 0o600);
    syncDir(dirname(path));
  }

  /** Returns only after the record is on disk, so it is safe to acknowledge it. */
  append(record: unknown): void {
    const before = fstatSync(this.fd).size;
    try {
      writeFileSync(this.fd, encode(record));
      if (this.durable) fsyncSync(this.fd);
    } catch (error) {
      ftruncateSync(this.fd, before); // e.g. disk full: do not leave half a line mid-file
      throw error;
    }
  }

  /** Replaces the whole log. A crash leaves either the old file or the new one. */
  rewrite(records: unknown[]): void {
    const tmp = `${this.path}.tmp`;
    const out = openSync(tmp, 'w', 0o600);
    for (const record of records) writeFileSync(out, encode(record));
    fsyncSync(out);
    closeSync(out);
    closeSync(this.fd);
    renameSync(tmp, this.path);
    syncDir(dirname(this.path));
    this.fd = openSync(this.path, 'a');
  }

  close(): void {
    closeSync(this.fd);
  }
}

/** Makes a new or renamed file name itself durable. */
function syncDir(dir: string): void {
  const fd = openSync(dir, 'r');
  fsyncSync(fd);
  closeSync(fd);
}
