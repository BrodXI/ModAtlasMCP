# Provider reliability and reproducible performance QA

**Scope:** the nearest CI-friendly measurement to a user's search is an actual MCP client calling `search_mods` over the SDK's in-memory transport. Only the upstream fetch is substituted. It cannot benchmark the WAN, prove live credential validity, or establish catalog-wide recall.

## Reproduce

```sh
npm ci
npm run typecheck
npm test
npm run build
node scripts/qa-atlas-bench.ts
node scripts/qa-atlas-bench.ts --modio
```

Each benchmark creates a new temporary `MODATLAS_HOME`, clears provider environment variables, uses a synthetic credential and rejects unexpected fetch destinations. The two runs use 12 distinct queries, then the same 12 queries again. Each expected first result has a known provider ID. The fixture adds 4 ms latency per fetch. Independent trials start with fresh host pacing. The cold tier means *previously unseen queries in one process*, not twelve separate Node startups. Bytes are the serialized MCP result, before framing. P95 is nearest-rank (the maximum for N=12); dates, host load and scheduler effects limit between-run comparisons. CPU is total process CPU time (not system-wide); RSS is sampled after each request, not an OS high-water mark. “Zero network” measures cache effects at the whole-stack level, not only SQLite. Never use live mod.io for performance measurements ([API terms §3.5](https://mod.io/legal/apiterms)).

Optional single **functional** probes: `node scripts/qa-atlas-bench.ts --live`. It does not look up keys, reports no timings, stores no upstream body, and does no retries or catalog walks. For a release repeat the exact baseline harness against the final integrated checkout.

### Baseline: 891eecdb76b7138dc2acb29db149f92f085072e4

Windows x64, Node 26.12.1. Isolated source checkout; clean typecheck; 58/58 existing tests, zero failures/skips, 19.14 s. Production bundling succeeded. A separate *worktree packaging* defect was identified: a junction to shared dependencies can make the baseline build script report zero included packages and generate an empty notice file. Inspect the output notice before shipping.

| Simulated real MCP search | N | median / P95 ms | Fetches | Zero-network trials | Exact first result | Median result bytes |
|---|---:|---:|---:|---:|---:|---:|
| CurseForge cold | 12 | 16.11 / 46.50 | 12 | 0 | 12/12 | 371 |
| CurseForge warm | 12 | 0.29 / 0.60 | 0 | 12 | 12/12 | 370 |
| mod.io cold | 12 | 15.63 / 65.30 | 13 | 0 | 12/12 | 367 |
| mod.io warm | 12 | 0.30 / 0.46 | 0 | 12 | 12/12 | 366 |

Both tiers combined, by process: CurseForge 46 ms CPU / 223.68 ms wall (~21% of one logical CPU), peak sampled RSS 118.22 MiB. mod.io 63 ms / 237.67 ms (~27%), 119.93 MiB. High warm hits in the CurseForge baseline include caching that the upgrade intentionally disables. Niche relevance and authenticity are separate from this synthetic exact-name measurement.

**Live anonymous baseline:** CFWidget returned the expected JEI project ID 238222. Official mod.io `GET /v1/games?_limit=1` returned 401 without credentials. No live authenticated tests or failure/load injections; no game accounts or private caches were accessed.

## Before-implementation parity and risk assessment

| Area and evidence | Baseline | Delivery / choice |
|---|---|---|
| HTTP per-host scheduling, retries and circuit breaking | Present; waiting requests could not cancel, Retry-After dates were ignored. | Abort-aware waiting and individual in-flight subscribers; host cooldown shared on first valid Retry-After. Include seconds and HTTP-date. |
| Credential scope and redirects | A shared static "key" marker allowed different account headers to hit the same cache; headers could follow redirects; errors repeated arbitrary response fragments. | Credential-dependent reads use bounded process-local storage with opaque per-session keys; no credential-bearing request in disk cache. No authenticated redirect or provider-body echo. `private:true` makes exchanges non-cached, non-deduplicated, and non-retried by default. |
| Cached JSON, pending responses and body sizes | Malformed successful response could poison later reads; 202 treated like final data; cached body could exceed a later caller's lower byte limit. | Validate JSON before storage, bound success/error reads, reject pending GET/oversize explicitly, honor no-store. ETag revalidation and approved public stale fallback retained. |
| [CurseForge terms §3.1](https://support.curseforge.com/support/solutions/articles/9000207405-curseforge-3rd-party-api-terms-and-conditions), [CFWidget](https://cfwidget.com/) | Credentialed/public HTTP payloads and normalized CF records, including versions/FTS, could be stored or reused. | For CF/CFWidget no upstream payload cache regardless of caller TTL. No new catalog/version rows, ignored legacy rows and vocabulary. User database and packs are not wiped. In-flight identical reads can share one round trip. |
| [mod.io API](https://docs.mod.io/restapiref/), [SDK cache implementation](https://github.com/modio/modio-sdk/blob/0b5aa1cefa1a9751b2e39e5351276d39466a1499/modio/modio/cache/ModioCacheService.ipp) | Per-host limits, but no HTTP-date cooldown or private credential separation. | Reuse Node fetch pooling, SQLite for eligible public content, scoped and bounded in-process reads. No native SDK, background indexer, or live load tests. |
| [ModWrench authentication implementation](https://github.com/171county/modwrench/blob/8d607ef32250d9e7dd3a85202d4f861cad314704/packages/modio/src/auth.ts), [CF adapter](https://github.com/UberMorgott/curseforge-mcp-server/blob/2490402c02d5f7c7971ef020f3928b0fb96071ba/src/clients/curseforge-client.ts) | Baseline did not test rotating identities, queued requests, or safe refusal. | Exercise common transport, auth/partial-result boundaries in focused tests; no borrowed code/SDK dependencies. CF SDK wrapper alone would not fix data retention. |

## Failure evidence and scope

The first ten targeted tests were run against pristine baseline and the candidate: **one passed / nine failed on baseline** (only real loopback timeout/recovery passed). The candidate corrected all nine. Two additional tests independently check reopening an actual SQLite file with legacy records and ETag/no-store transitions. `test/atlas-reliability.test.ts` uses synthetic identities, controlled HTTP mock outcomes, a real loopback socket for timeouts, and real SQLite. Credential invalidity vs expiration may produce the same upstream 401; no invented diagnostic claims. No destructive fault injection reaches an external host. The 64-bit FTS test initializes the same large SQLite last-insert ID that made an unrelated update throw; statements now preserve 64-bit mutation result IDs.

The transport cannot certify provider data shapes, permit private redistribution, or invent reasons for unavailable data. Those are tested in provider-specific suites. Native OS credential persistence outside the tested platform, actual downstream platform compatibility, and live authenticated data require separate evidence.

## Final independent round

Fresh archive of **6bede1c147a77d881f088a43d47f139b4615e78d**, a separate dependency installation and temporary configuration/database. Windows x64, Node 26.12.1. `npm ci --ignore-scripts`, typecheck and production build all exited 0. **162/162 tests passed** in 19.386 s; zero failures, skips or cancellations. Bundle SHA-256 `045be466156acf7fdc36929a5f3b05d63ea172928110a7f5575ed196234620f5`; 13 notices (14,586 bytes). Ordinary locally installed dependencies preserved the notices.

**Matched continuous runs.** Same corrected driver on baseline 891eecd and final candidate 6bede1c, using `node scripts/qa-atlas-bench.ts --steady` and `node scripts/qa-atlas-bench.ts --modio --steady`. These drive a real MCP client and server with simulated upstream fetches. Normal host pacing and credential-scoped cache persist between requests. These are client measurements, not live provider benchmarks.

| Provider/tier | Baseline p50 / p95 ms | Final p50 / p95 ms | Fetches before → after | No-network trials before → after | Median MCP bytes before → after |
|---|---:|---:|---:|---:|---:|
| CurseForge cold | 15.58 / 35.18 | 15.77 / 43.27 | 12 → 12 | 0 → 0 | 371 → 339 |
| CurseForge repeated | 0.32 / 0.53 | 187.69 / 205.89 | 0 → 12 | 12 → 0 | 370 → 340 |
| mod.io cold | 15.39 / 60.46 | 14.97 / 55.50 | 13 → 13 | 0 → 0 | 367 → 335 |
| mod.io repeated | 0.30 / 0.45 | 1.35 / 1.94 | 0 → 0 | 12 → 12 | 366 → 334 |

Every tier: **12/12 correct first results**, on both revisions. The repeated CurseForge penalty is intentional: each query fetches anew, so the 24-query burst enters host pacing (5 requests/s). mod.io's repeated queries avoid network requests, but are ranked again rather than returned from a cross-account result cache.

| Both tiers combined | CPU ms before → after | Wall ms before → after | CPU / wall before → after | Sampled peak RSS MiB before → after |
|---|---:|---:|---:|---:|
| CurseForge | 62 → 203 | 211.24 → 1840.49 | 29% → 11% | 117.01 → 117.74 |
| mod.io | 63 → 47 | 232.31 → 233.93 | 27% → 20% | 117.87 → 117.99 |

CPU includes Node's worker threads. These are small samples on a shared development PC. Repeat on target hardware for precise speed comparisons. A preliminary mod.io test fixture incorrectly returned result_limit=50 when the client requested 2. The adapter correctly rejected it. Timings from that invalid run are excluded; the corrected driver echoes requested pagination and rejects groups with an incorrect first ID.

**Independent integration review:** controlled fixtures on interim 276aee3 showed an unauthorized mod.io search could reintroduce legacy full-text results, missing research credentials were misreported as not-found, a restricted game search called four unrelated catalogs, and truncated responses could be silent. Follow-ups isolated the permission-checked history, preserved failure kinds, scoped catalog discovery, and labeled/escaped untrusted response fields. The final regression suite also covers unsupported filter arguments, absence of platform evidence and pack persistence restrictions.

**Live versus simulated:** an anonymous CFWidget request returned JEI (238222), and the official mod.io catalog refused anonymous access with HTTP 401. Neither was a load test. No live user credentials, email-code exchanges, account changes, uploads or publication were attempted. Local passing tests do not certify every catalog, macOS/Linux native keychains or live authenticated queries.
