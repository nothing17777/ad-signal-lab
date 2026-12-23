# Interview preparation: 15 questions about this code

Read the named function before reading the answer, then try to answer out loud.

**1. What happens to one batch of events, start to finish?**
`createApp` (src/server.ts) reads and parses the body, then `Pipeline.ingest` (src/pipeline.ts) checks the idempotency key, validates each event (`validateEvent`, src/schema.ts), applies the region policy and hashing (`applyPolicy`, src/privacy.ts), drops same-channel repeats, writes one record with `Log.append`, and only then updates memory and replies.

**2. Difference between idempotency and deduplication?**
Idempotency protects one *request*: a retry with the same key gets the original answer and nothing changes; the same key with a different body gets 409. Deduplication protects one *fact*: the same purchase sent in different requests or by browser and server. Both are in `Pipeline.ingest`; the merge is `dedupe` in src/attribution.ts.

**3. Why keep both the browser and server copy?**
The server copy may have an email, the browser copy an anonymous ID. Merging their identifiers is what links the purchase to the ad click. `dedupe` also keeps the merged event attributable only if every copy was.

**4. How do you handle late and out-of-order events?**
Nothing depends on arrival order. Each event has `time` (when it happened) and `received`. Views sort by `time` (`dedupe`, `attribute`), so a late click is credited the next time conversions are computed. The difference `received - time` feeds the lateness monitor (`observations`, src/quality.ts). Events older than 30 days are rejected. Test: "arrival order does not change the result".

**5. The process dies halfway through a write. What then?**
`recover` (src/log.ts) checks each line's CRC and truncates a bad final line. The client never got a reply, so it retries. A bad line *before* a good one is not a crash pattern, so startup fails. `rewrite` uses write-temp, `fsync`, `rename`, so a crash leaves the old or the new file.

**6. Is hashing an email enough to anonymise it?**
No. It is pseudonymisation: the same email always gives the same value, so records stay linkable, and with an unkeyed hash anyone can hash a list of addresses and compare. `hasher` uses HMAC, which forces the attacker to have the key; whoever has it can still do the comparison.

**7. How would you prove no raw PII is stored or logged?**
You cannot prove it with a test, but you can try to break it: "raw email and phone never reach disk, responses or logs" in test/privacy.test.ts plants values in wrong fields, broken JSON, URL and headers, then searches everything. The defences: error strings name fields only, the JSON parser's message is discarded (`parse`, src/server.ts), logs hold route and status, unknown field names are sanitised (`safeName`).

**8. How does deletion reach derived data?**
`Pipeline.deleteUser` hashes the given identifier, follows links to the person's other identifiers, removes their events and anonymous twins of those events, rewrites the log, rebuilds indexes and rewrites `derived/conversions.json`. Batch records stay, empty, so a retried request cannot restore the data. It does not recall released reports, and it keeps no block list.

**9. Explain your attribution and how you know it is right.**
`attribute`: group touches by person with union-find (`Identity`), sort by time, binary search for the last touch at or before the purchase; a click within 7 days beats a view within 1 day. `attributeBruteForce` does the same with no sorting, searching or union-find, and the two must agree on 3000 random inputs. That shows the fast version matches the simple one, not that last-click is a good model.

**10. What is differential privacy here, and what is the sensitivity?**
Adding or removing one person changes any output's probability by at most e^ε. `boundedTotals` (src/reporting.ts) lets a person add at most 1 to counts and $200 to values *across the whole report*, so the L1 sensitivities are 1 and 200. `noisyReport` gives each statistic ε/2 and adds Laplace noise of scale sensitivity/(ε/2). Releases add up (`Budget`).

**11. Why not `-scale * Math.log(Math.random())`?**
`Math.random` is not cryptographically secure, and floating-point Laplace samples have gaps: some outputs are only possible for some true values (Mironov 2012). `discreteLaplace` (src/noise.ts) uses only integers and `crypto.randomInt`. Still open: timing side channels.

**12. Why is the error still about 8% at large ε?**
Contribution limiting. Repeat buyers are cut to one conversion, a bias that exists with zero noise. Raising the limit lowers bias but raises sensitivity, so more noise. Choosing the limit by looking at the data would itself leak. Run `npm run eval:privacy`.

**13. Attribution says retargeting drove 2401 buyers. Did it?**
No, about 305 (`npm run eval:incrementality`). Retargeting reaches people already likely to buy. The holdout (`estimateLift`, src/incrementality.ts) compares everyone *assigned* to see ads with everyone assigned not to. Filtering to people who actually saw the ad would break the randomisation. The interval is wide: it includes zero in 11 of 30 runs.

**14. How did you choose alert thresholds, and what would they miss?**
Grid search on seeds 1–20, reported on 101–160 (scripts/eval-quality.ts), aiming for at least 95% detection with median delay under 3 hours and then the fewest false alarms. Misses: a 1-hour time-zone shift, duplicates sent with new IDs, slow drift that the 7-day baseline (`healthByHour`) absorbs. The faults and noise are simulated by src/feedsim.ts.

**15. How does this relate to SKAN, PCM and Privacy Sandbox, and how would you scale it?**
Apple's and WebKit's systems attribute on the device and send limited, delayed or thresholded reports; this attributes on a trusted server and adds noise to aggregates. Google retired the Sandbox measurement APIs in Chrome; a W3C attribution draft continues (docs/CONCEPTS.md). To scale: partition the log by person, group-commit `fsync`, move dedup state to a keyed store with expiry, compute attribution as a stream or batch job, and handle deletion by partition rewrite or per-user keys.
