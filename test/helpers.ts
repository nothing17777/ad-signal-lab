import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Pipeline } from '../src/pipeline.ts';

export const NOW = Date.parse('2026-09-10T12:00:00Z');

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'adlab-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function testPipeline(t: TestContext, dir = tempDir(t), key?: Buffer): Pipeline {
  const pipeline = new Pipeline(dir, { durable: false, key });
  t.after(() => pipeline.close());
  return pipeline;
}

let counter = 0;
export function event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: `e${counter++}`,
    name: 'purchase',
    time: NOW - 60_000,
    region: 'us',
    consent: 'granted',
    user: { anon_id: 'anon-1' },
    value_cents: 1999,
    currency: 'USD',
    ...overrides,
  };
}

export const click = (overrides: Record<string, unknown> = {}) =>
  event({ name: 'ad_click', campaign: 'cmp_search', value_cents: undefined, currency: undefined, ...overrides });

/** Runs the real server in its own process so tests can read its output and kill it. */
export async function startServer(dataDir: string): Promise<{ url: string; child: ChildProcess; output: () => string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'src', 'server.ts')], {
    env: { ...process.env, DATA_DIR: dataDir, PORT: '0' },
  });
  let out = '';
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const url = await new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      out += chunk.toString();
      const match = out.match(/listening on (\S+)/);
      if (match) resolve(match[1]!);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', () => reject(new Error(`server exited: ${out}`)));
  });
  const stop = async () => {
    child.kill('SIGKILL');
    await exited;
  };
  return { url, child, output: () => out, stop };
}

export async function post(url: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url + path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}

/** Every file below a directory, joined, for searching. */
export function allText(dir: string): string {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile())
    .map((f) => readFileSync(f, 'latin1') + '\n' + f)
    .join('\n');
}
