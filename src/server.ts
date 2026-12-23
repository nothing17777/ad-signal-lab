import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Conflict, MAX_BATCH, Pipeline } from './pipeline.ts';
import { normaliseEmail, normalisePhone } from './schema.ts';
import { Budget, BudgetExhausted, DEFAULT_REPORT, release } from './reporting.ts';
import { healthByHour, observations } from './quality.ts';
import { HOUR } from './types.ts';

const MAX_BODY = 1_000_000;
const SOURCE = /^[a-z][a-z0-9-]{1,31}$/;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Read an oversized body to the end but keep none of it: stopping early closes the
  // socket, and the client then sees a network error instead of the 413.
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= MAX_BODY) chunks.push(chunk as Buffer);
  }
  if (size > MAX_BODY) throw new HttpError(413, 'body is larger than 1 MB');
  return Buffer.concat(chunks).toString('utf8');
}

function parse(body: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    // The parser's own message quotes the input, so it is not passed on or logged.
    throw new HttpError(400, 'body is not valid JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'body must be a JSON object');
  return value as Record<string, unknown>;
}

export interface Options {
  campaigns?: string[];
  budget?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export function createApp(pipeline: Pipeline, options: Options = {}): Server {
  const now = options.now ?? Date.now;
  const log = options.log ?? console.log;
  const campaigns = options.campaigns ?? ['cmp_retargeting', 'cmp_search', 'cmp_video', 'cmp_prospecting'];
  const budget = new Budget(options.budget ?? 4, join(pipeline.dataDir, 'budget.json'));

  async function route(req: IncomingMessage): Promise<{ name: string; body: unknown }> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const name = `${req.method} ${url.pathname}`;
    if (name === 'POST /v1/events/browser' || name === 'POST /v1/events/server') {
      const raw = await readBody(req);
      const { source, events } = parse(raw);
      if (typeof source !== 'string' || !SOURCE.test(source)) throw new HttpError(400, 'source: must look like "web-shop"');
      if (!Array.isArray(events) || events.length < 1 || events.length > MAX_BATCH) throw new HttpError(400, `events: must be a list of 1 to ${MAX_BATCH}`);
      const header = req.headers['idempotency-key'];
      const channel = url.pathname.endsWith('browser') ? 'browser' : 'server';
      return { name, body: pipeline.ingest({ channel, source, events, rawBody: raw, idempotencyKey: header as string | undefined, now: now() }) };
    }
    if (name === 'POST /v1/users/delete') {
      const { user } = parse(await readBody(req));
      if (typeof user !== 'object' || user === null) throw new HttpError(400, 'user: is required');
      const fields = Object.values(user);
      if (!fields.length || fields.some((v) => typeof v !== 'string')) throw new HttpError(400, 'user: give anon_id, email or phone as text');
      const { email, phone } = user as Record<string, string>;
      // Answering "removed 0" to a typo would look like a successful deletion.
      if (email !== undefined && !normaliseEmail(email)) throw new HttpError(400, 'user.email: is not an email address');
      if (phone !== undefined && !normalisePhone(phone)) throw new HttpError(400, 'user.phone: needs "+" and a country code');
      return { name, body: pipeline.deleteUser(user as Record<string, string>, now()) };
    }
    if (name === 'POST /v1/reports') {
      const { epsilon } = parse(await readBody(req));
      if (typeof epsilon !== 'number' || !(epsilon >= 0.01 && epsilon <= 10)) throw new HttpError(400, 'epsilon: must be a number from 0.01 to 10');
      const rows = release(pipeline.conversions(now()), { ...DEFAULT_REPORT, campaigns, epsilon }, budget);
      return { name, body: { epsilon, budgetRemaining: budget.remaining, rows } };
    }
    if (name === 'GET /v1/health') {
      // Score up to the last complete hour, so a source that has gone quiet still shows.
      const lastHour = Math.floor(now() / HOUR) - 1;
      return { name, body: { sources: Object.fromEntries(healthByHour(observations(pipeline.records), lastHour)) } };
    }
    throw new HttpError(404, 'not found');
  }

  return createServer((req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown, name: string) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      // Only route names and status codes are logged: never bodies, headers or query strings.
      log(`${name} ${status}`);
    };
    route(req)
      .then(({ name, body }) => send(200, body, name))
      .catch((error: unknown) => {
        const status =
          error instanceof HttpError ? error.status : error instanceof Conflict ? 409 : error instanceof BudgetExhausted ? 429 : 500;
        const message = status === 500 ? 'internal error' : (error as Error).message;
        if (status === 500) log(`error ${(error as Error).name}`);
        send(status, { error: message }, 'request');
      });
  });
}

if (process.argv[1] === import.meta.filename) {
  const dataDir = process.env.DATA_DIR ?? 'data';
  const pipeline = new Pipeline(dataDir, { durable: process.env.FSYNC !== 'off' });
  if (pipeline.truncatedBytes) console.log(`recovered: removed ${pipeline.truncatedBytes} bytes of an unfinished write`);
  pipeline.sweep(Date.now());
  const server = createApp(pipeline);
  setInterval(() => pipeline.sweep(Date.now()), 3_600_000).unref();
  // Loopback only: there is no authentication.
  server.listen(Number(process.env.PORT ?? 8787), '127.0.0.1', () => {
    console.log(`listening on http://127.0.0.1:${(server.address() as { port: number }).port}`);
  });
}
