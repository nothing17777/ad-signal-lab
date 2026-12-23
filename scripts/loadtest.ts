// Starts the real server in a second process and posts batches to it over loopback.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { cpus, totalmem, tmpdir, release } from 'node:os';
import { join } from 'node:path';

const SECONDS = Number(process.env.SECONDS_PER_RUN ?? 10);
const CONCURRENCY = 8;
const RUNS = [
  { batch: 1, fsync: true },
  { batch: 100, fsync: true },
  { batch: 500, fsync: true },
  { batch: 100, fsync: false },
];

async function run({ batch, fsync }: (typeof RUNS)[number]) {
  const dir = mkdtempSync(join(tmpdir(), 'adlab-load-'));
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'src', 'server.ts')], {
    env: { ...process.env, DATA_DIR: dir, PORT: '0', FSYNC: fsync ? 'on' : 'off' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const url = await new Promise<string>((resolve, reject) => {
      child.stdout.on('data', (chunk: Buffer) => {
        const match = chunk.toString().match(/listening on (\S+)/);
        if (match) resolve(match[1]!);
      });
      child.once('exit', () => reject(new Error('server exited')));
    });

    const latencies: number[] = [];
    let id = 0;
    let events = 0;
    const started = performance.now();
    const worker = async () => {
      while (performance.now() - started < SECONDS * 1000) {
        const list = Array.from({ length: batch }, () => {
          const n = id++;
          return {
            event_id: `load-${n}`, name: 'purchase', time: Date.now(), region: 'us', consent: 'granted',
            user: { anon_id: `a-${n % 50_000}`, email: `user${n % 50_000}@example.test` }, value_cents: 1999, currency: 'USD',
          };
        });
        const body = JSON.stringify({ source: 'shop-server', events: list });
        const t0 = performance.now();
        const res = await fetch(`${url}/v1/events/server`, { method: 'POST', body });
        const reply = (await res.json()) as { accepted: number };
        latencies.push(performance.now() - t0);
        if (res.status !== 200 || reply.accepted !== batch) throw new Error(`unexpected reply ${res.status}`);
        events += batch;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    const seconds = (performance.now() - started) / 1000;
    latencies.sort((a, b) => a - b);
    const q = (p: number) => latencies[Math.floor(p * (latencies.length - 1))]!.toFixed(1);
    console.log(
      `batch=${String(batch).padEnd(4)} fsync=${fsync ? 'on ' : 'off'} requests=${String(latencies.length).padEnd(6)} events/s=${String(Math.round(events / seconds)).padEnd(7)} ` +
        `p50=${q(0.5)}ms p95=${q(0.95)}ms p99=${q(0.99)}ms log=${(statSync(join(dir, 'events.log')).size / 1e6).toFixed(0)}MB`,
    );
  } finally {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`${cpus()[0]!.model}, ${cpus().length} cores, ${(totalmem() / 2 ** 30).toFixed(0)} GiB, Darwin ${release()}, Node ${process.version}`);
console.log(`${CONCURRENCY} concurrent clients, ${SECONDS}s per run, client and server on the same machine; data dir under ${tmpdir().startsWith('/Volumes') ? 'an external volume' : 'the system temp dir'}`);
for (const config of RUNS) await run(config);
