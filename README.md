# ad-signal-lab

A small ad conversion measurement pipeline that asks how well ads worked while protecting the people being measured. It runs **entirely on synthetic data**.

**[Play the budget game](https://nothing17777.github.io/ad-signal-lab/)** or **[see the results](https://nothing17777.github.io/ad-signal-lab/results.html)**

![The budget game: sales credited to each campaign next to what the test group measured](docs/img/share.png)

In the game you spend $12,000 a week for four weeks and try to find the ads that cause sales. Each week runs this project's simulator, attribution and holdout estimate in your browser: `npm run site` strips the types from `src/` into `docs/lib/`, and CI checks the two match. The prices and later markets are made up for the game, and ads never wear out in it.

Events come in from a browser and a server, identities are hashed before anything is stored, purchases are credited to ads, reports are released with differential-privacy noise, data feeds are watched for breakage, and last-click credit is checked against a randomised holdout.

TypeScript on Node 24. No runtime dependencies; TypeScript and Node's type definitions are the only development ones.

## Quick start

```sh
npm ci
npm run check        # type check
npm test
npm start            # API on http://127.0.0.1:8787
npm run demo:serve   # game and results on http://127.0.0.1:8788
npm run site         # rebuild docs/lib after changing src/
```

```sh
curl -s http://127.0.0.1:8787/v1/events/server \
  -H 'idempotency-key: demo-1' \
  -d "{\"source\":\"shop-server\",\"events\":[{\"event_id\":\"order-1\",\"name\":\"purchase\",\"time\":$(date +%s)000,\"region\":\"us\",\"consent\":\"granted\",\"user\":{\"email\":\"someone@example.test\"},\"value_cents\":2500,\"currency\":\"USD\"}]}"
```

| Endpoint | Purpose |
|---|---|
| `POST /v1/events/browser`, `POST /v1/events/server` | batches of up to 1000 events; optional `Idempotency-Key` |
| `POST /v1/users/delete` | `{"user":{"email":…}}` (or `phone`, `anon_id`) |
| `POST /v1/reports` | `{"epsilon":1}`, spends privacy budget (total 4) |
| `GET /v1/health` | hourly quality measures per source |

Set `HASH_KEY` to supply the hashing key; otherwise one is generated in the data directory (`DATA_DIR`, default `data/`).

## Architecture

```
batch ─► schema.ts ─► privacy.ts ─► pipeline.ts ─► log.ts (append, fsync)
         validate     policy, hash   dedup, idempotency
                                          │
              ┌───────────────────────────┼──────────────────┐
        attribution.ts               quality.ts        deletion / expiry
              │                                        (rewrite the log)
        reporting.ts + noise.ts
        limits, noise, budget

synth.ts, feedsim.ts ─► experiments.ts ─► scripts/ ─► docs/ (static dashboard)
```

## Design decisions

- **One log line per batch**, with a CRC. A batch is stored completely or not at all, together with its idempotency key. On restart a half-written last line is cut off; damage anywhere else stops the server instead of discarding data.
- **Deduplication at two points.** A repeat on the same channel is dropped on arrival. A browser copy and a server copy are both kept, because one may carry identifiers the other lacks, and merged when read (same name and event ID within 48 hours). Merging sorts by event time, so arrival order does not matter.
- **Keyed hashes (HMAC-SHA-256)** of normalised identifiers, so that guessing emails needs the key.
- **Errors and logs never repeat input values.** JSON parser messages quote the input, so they are replaced.
- **Views are computed from the log.** Deletion only has to rewrite the log and one derived file.
- **Integer noise.** Exact discrete Laplace sampling; no floating-point noise is generated.
- **Fixed campaign list, fixed limits.** Choosing them from the data would itself leak.

## Privacy: what this does and does not do

- Hashing is **pseudonymisation, not anonymisation**. Whoever holds the key can test whether a given email is present, and hashed records are still about a person.
- The files in `policies/` are **simplified examples**. They are not legal advice and not a claim of compliance with GDPR, CCPA or any other law.

**Differential privacy threat model.** The reader of released reports is untrusted; the server, its operator and its disk are trusted. The protected unit is one linked identity. Each contributes at most one conversion (value at most $200) to a report. Each report spends its ε, split between counts and values; spends add up and are saved before results exist. "Minimum group size" is applied to the *noisy* count, because hiding on the true count would reveal something about it.

**Not protected:**
- Anyone with access to the data directory: the log holds exact events.
- Timing side channels: the sampler's running time depends on the noise drawn.
- A person with two unlinked devices counts as two; a shared device can merge two people.
- Deleting `budget.json`, or copying the data to another directory, resets the budget.
- Deletion does not recall reports already released.
- The classic floating-point attack on Laplace noise (Mironov 2012) is avoided by sampling integers, but this code has had no independent security review and should not protect real data.
- The evaluation commands compare noisy results with exact ones without spending budget. That is only acceptable because the data is synthetic.

## How it is tested

`npm test` (35 tests):

- Attribution against a deliberately naive reference on 3000 random inputs with many ties and shared identifiers.
- The server process is killed with `SIGKILL` under load; every acknowledged batch must still be there, with no half batches.
- Raw emails and phone numbers are planted, including in the wrong fields, broken JSON, the URL and headers; all data files, responses and process output are searched.
- The noise sampler's frequencies are compared with the exact distribution.
- Retention, consent withdrawal, deletion, arrival-order independence, HTTP status codes, injected feed faults.

`SIGKILL` shows that acknowledged data survives a process crash. It does not test power failure.

## Measured results

All on synthetic data.

### Privacy against accuracy — `npm run eval:privacy`

Seed 1, 40,000 users, 500 noise draws per ε. Error is the mean relative error over four campaigns against exact attributed totals (1043, 931, 111 and 68 conversions). Errors exclude withheld cells.

| ε | count error | value error | cells withheld |
|---|---|---|---|
| 0.05 | 25.43% | 96.41% | 4.35% |
| 0.1 | 16.96% | 56.19% | 1.40% |
| 0.25 | 11.64% | 30.12% | 0% |
| 0.5 | 9.36% | 19.33% | 0% |
| 1 | 8.21% | 13.94% | 0% |
| 2 | 7.85% | 10.80% | 0% |
| 4 | 7.69% | 9.43% | 0% |
| 8 | 7.68% | 9.05% | 0% |

**Unflattering:** no budget gets the count error below about 7.7%. That floor comes from keeping only one conversion per person (7.69% on counts, 8.84% on values, with no noise at all). Small campaigns suffer most at low ε.

### Feed monitoring — `npm run eval:quality`

Thresholds chosen on seeds 1–20, reported on seeds 101–160, 14 simulated days each.

| injected fault | caught within 48 h | median hours | slowest | false alarms per feed per week |
|---|---|---|---|---|
| partner stops sending | 180/180 | 2 | 7 | 0.011 |
| partner sends twice | 180/180 | 2 | 4 | 0.006 |
| time zone slips 7 h | 180/180 | 1 | 5 | 0.000 |
| identifiers go missing | 174/180 | 3 | 40 | 0.000 |
| field renamed | 180/180 | 1 | 5 | 0.017 |

Read these with care. The faults are large and the noise model is one I defined, so real feeds would be harder. This evaluation simulates hourly statistics directly; only the stopped-feed case is also tested through the real pipeline. And:
- A **1-hour** time-zone shift would not alert: the chosen threshold is 120 minutes.
- "Sends twice" means repeated event IDs. Copies with new IDs would look like extra volume, and only volume *drops* are monitored.
- The baseline is the previous seven days, so a fault left in place eventually becomes "normal".

### Attribution against the holdout — `npm run eval:incrementality`

100,000 users per seed (before consent filtering), 30 seeds, 20% holdout. Means per seed, counted in people.

| campaign | credited | truly caused | holdout estimate | credited ÷ caused | 95% interval contains truth | interval includes zero |
|---|---|---|---|---|---|---|
| retargeting | 2401 | 305 | 303 | 7.9 | 29/30 | 11/30 |
| search | 1991 | 189 | 208 | 10.6 | 27/30 | 16/30 |
| video | 292 | 271 | 276 | 1.1 | 27/30 | 0/30 |
| prospecting | 163 | 158 | 168 | 1.0 | 30/30 | 1/30 |

Attribution credits retargeting and search with many purchases that would have happened anyway. The holdout is right on average but noisy: for those two campaigns it often cannot tell the effect from zero. The sizes of these gaps follow from parameters set in `src/synth.ts`; they illustrate the mechanism and say nothing about real advertising.

### Load test — `npm run loadtest`

Apple M5 Pro (18 cores), 48 GiB, Darwin 25.6.0, Node v24.24.0. Eight concurrent clients for 10 s per row, client and server on the same machine over loopback, data on the internal disk. One run; expect variation.

| batch size | fsync | events/s | p50 | p95 | p99 |
|---|---|---|---|---|---|
| 1 | on | 301 | 20.9 ms | 46.8 ms | 50.9 ms |
| 100 | on | 23,353 | 26.3 ms | 59.0 ms | 64.7 ms |
| 500 | on | 61,005 | 49.7 ms | 110.9 ms | 118.5 ms |
| 100 | off | 95,703 | 6.4 ms | 14.6 ms | 19.3 ms |

One `fsync` per request dominates. Single-event requests are slow; grouping several requests into one `fsync` would be the next improvement.

## Limitations

- One process, one data directory, no lock against a second server, no authentication or TLS (it listens on loopback only).
- All events are also held in memory; reports, health and deletion scan all of them, and deletion rewrites the whole log. This suits a lab, not large volumes.
- One advertiser, one currency, four fixed campaigns.
- Restricted formats keep obvious contact details out of free-text fields, but cannot prove a sender never hides personal data in an ID that looks legitimate (a source name or an unknown field name made of letters is stored).
- Changing `HASH_KEY` orphans existing identifiers, so deletion by email would no longer find them.
- After deletion nothing stops the same person's future events from being accepted.
- No browser tag, mobile SDK or connection to any ad platform. See [docs/CONCEPTS.md](docs/CONCEPTS.md).

## Licence

MIT
