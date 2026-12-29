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
