# CurseForge and mod.io integration — verified results

The original `main` revision was `891eecdb76b7138dc2acb29db149f92f085072e4`. The exact independently tested production-source revision is `6bede1c147a77d881f088a43d47f139b4615e78d`; subsequent commits contain the benchmark driver correction, the production bundle and documentation/whitespace only. The final generated executable is 2,071,140 bytes, SHA-256 `045be466156acf7fdc36929a5f3b05d63ea172928110a7f5575ed196234620f5`. Rebuild produced identical bytes. The 13 bundled package license notices (14,586 bytes) are intact; no dependencies added. No live installation, main merge, public release, key sharing, external account modification, or mod publishing performed.

## Six independent workers and review

Six concurrent workers were launched with GPT-6.2 Astra Ultra requested; the runtime reported six active workers without independently exposing effective model/effort receipts. Each worked on an isolated branch from the same base. Coordinator reviewed actual diffs, integrated fixes, and ran final tests. Source branch commits (before cherry-picking):

| Lane | Last commit | Work and independent review |
|---|---|---|
| 1 — CurseForge official | `60ee0c1` | Full bounded read catalogue, supported games/classes/sorts, author/project/file details, release paging, changelogs, batch projects/files and exact/partial fingerprint handling; preserve download restrictions and same-file version/loader evidence. 20/20 targeted. Reviewed search/HTTP, found prohibited embedding storage and wrong combined compatibility. |
| 2 — CurseForge keyless | `0fce945` | Canonical numeric/slug/URL, author project list, explicit personal locator bookmarks, constrained fuzzy matching and reciprocal cross-provider evidence. 18/18 targeted. Independently reran core 18/18 at review revision and identified game-scope/URL defects, fixed. |
| 3 — mod.io core | `003993c` | Catalogues, native tags/sorts, releases/file/platform evidence, comments/stats/metadata/events/media/related and supported collections, bounded pagination, dependency handling, identity and visibility verification; all 17 reference registrations mapped, duplicate contract consolidated. Final integrated core suite 20/20. Reviewed auth; found documented email-response mismatch, fixed. |
| 4 — mod.io auth/keyless | `26fc7b7` | Explicit key/bearer lifecycle, secure-only mod.io storage, configured official origin validation, scoped identity, documented opt-in email/OAuth services and bounded proven-public history/revocation; no credential writes over MCP. 13/13 targeted. Reviewed core visibility/cache and platform/loader/URL issues, fixed. |
| 5 — discovery/solver | `c1112ae` | Better niche relevance, exact identities, provenance, compatibility evidence, pinned releases/cycles/unknown dependencies, scoped filters, exclusion of restricted metadata from embeddings and pack persistence. 12/12 targeted; lane 70/70 full. Reviewed mod.io platform filter bug, fixed. |
| 6 — transport/reliability | see `docs/atlas-qa.md` | Independent baseline/retest, credential isolation, redirect/redaction/private response policy, no restricted persistence, malformed/queued/oversize handling, real cancellation, Retry-After/backoff and SQLite precision. 13/13 targeted, two full independent integration tests. Reviewed coordinator's API boundary, scope, truncation and failure classification, fixed. |

## Actual verification

- Before: 58/58 tests; clean TypeScript; successful bundling (1,912 KB).
- After: **162/162** tests, 0 failures/cancellations/skips, coordinator 19.79 s; independent clean archive + fresh dependency install 162/162, 19.386 s, matching SHA-256 and 13 package notices. All earlier tests kept intact. TypeScript and production build passed. CI configuration unchanged; local host Windows x64 Node 26.12.1. Actual macOS/Linux execution or Node 22 CI results not claimed until GitHub reports them.
- Actual bundled executable: MCP stdio initialize and tool listing worked, all 12 existing tool names retained, serialized tool schema 19,043 bytes (under the existing 20,000-byte test). Missing-credential diagnostics for both providers passed. A real public CFWidget JourneyMap ID `32274` returned matching project with partial coverage using the built executable. No keys used.
- Worker live public CFWidget: JourneyMap numeric/path, MysticDrew author (10 observed projects), JourneyMap 1,301 file metadata entries, WoW DBM 3358 and JEI 238222 confirmed, typo recovered from explicit bookmark; restricted file links/dependency metadata not inferred. Public CFWidget endpoint also sometimes returned 403; no bypass. Keyless global catalogue cannot be promised. Official CF /games without key returned 403. mod.io anonymous /games returned 401; no authorized live key/token present, so live credentialed calls are **blocked**, not passed. No live mod.io benchmarks because API terms restrict benchmarking.
- Six representative controlled searches selected expected top result for flashlight/Fusion, dark forest, realistic weapon handling, Fabric temperature, abandoned villages, and maintained alternative. Live Modrinth temperature results included Ice Age Survival, Real Temperature, and Scorchful; abandoned-village search returned Zombie Horses From Abandoned Villages. Unsubstantiated BONELAB Fusion/darkness claims were honestly returned as unverified or no matching result. No real-world mod installation or multiplayer compatibility proven by these checks.

## Before/after reproducible benchmark

Each provider uses **12 synthetic, distinct exact queries + identical 12 warm queries** through actual MCP client/server with deterministic fixture fetch delay 4 ms. Same driver on the base and final code, steady process with no artificial cache reset between queries. This is a controlled service benchmark, not internet/provider benchmarking. Timings vary by host; P95 nearest-rank with N=12. CPU process time, RSS sampled after calls. See `scripts/qa-atlas-bench.ts --steady` and `docs/atlas-qa.md` for reproduction and detailed methodology.

| Metric | CurseForge baseline | CurseForge final | mod.io baseline | mod.io final |
|---|---:|---:|---:|---:|
| Cold median ms | 15.58 | 15.77 | 15.39 | 14.97 |
| Cold P95 ms | 35.18 | 43.27 | 60.46 | 55.50 |
| Warm median ms | 0.32 | 187.69 | 0.30 | 1.35 |
| Warm P95 ms | 0.53 | 205.89 | 0.45 | 1.94 |
| Cold requests | 12 | 12 | 13 | 13 |
| Warm requests | 0 | 12 | 0 | 0 |
| Exact top match cold/warm | 12/12 each | 12/12 each | 12/12 each | 12/12 each |
| Median response bytes cold / warm | 371 / 370 | 339 / 340 | 367 / 366 | 335 / 334 |
| Sampled peak RSS MiB | 117.01 | 117.74 | 117.87 | 117.99 |
| Process CPU ms | 62 | 203 | 63 | 47 |

CurseForge's higher warm latency is intentional: default terms disallow caching API data; bounded pacing still applies. Never claim this as a throughput improvement. mod.io keeps transient authorized responses isolated to credential and platform, bounded public history separate. Fixture cold mod.io median and P95 improved; CPU declined and payload size shrank; warm calls remain sub-2 ms P95 in this test. Neither provider's true WAN performance nor global catalogue recall was benchmarked.

## Limits, security, and next phase

Feature comparison and omissions: `docs/PROVIDER-UPGRADE-PARITY.md` + five lane docs and QA report. Built from documented interfaces and independently written code; no code from unlicensed or copyleft references incorporated. CurseForge official API keys are non-transferable, not bundled, and provider terms forbid API-data caching and restrict competitive usage: seek provider approval or separate rights before hosted/commercial release; no default persistent CF-derived packs (existing files untouched), no synthesized restricted downloads. CFWidget is best-effort and may fail. mod.io full catalog requires legitimate key or access token and an official configured developer game/user API origin where required. Its email flow still requires a game API key; confidential-client OAuth requires app registration. The new desktop-oriented services do not submit real email/OAuth or expose credential input in MCP. Keyless mod.io fresh setup cannot discover arbitrary projects; only previously observed public metadata in a bounded local history, marked partial/stale with unknown compatibility/dependencies; revoked data is evicted. No private endpoint extraction/scraping/bypass. Read-only discovery is separate from account-changing actions. No new licensing agreement was accepted on behalf of the user.

Next: get separately authorized official provider credentials, validate live reads and actual file/compatibility metadata via ordinary functional checks; confirm provider licensing for distribution and permitted caching; add a beginner-friendly local setup app surface using the existing secure auth services and an installer/release after owner review. Run GitHub Windows/Linux CI and add a macOS vault test before release. Do not represent author descriptions as Fusion/Quest multiplayer runtime tests.
