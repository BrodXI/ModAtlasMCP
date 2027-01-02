# Benchmark history

Live results depend on the sites and the network on the day. All runs used no credentials, from one Linux container, Node 22.

## 2026-12-29: provider upgrade, against main at 3b3f84d

### Providers (live, `node scripts/live/compare.ts <checkout> <out.json>`)
| Measure | Before | After |
| --- | --- | --- |
| Original judged queries, right answer | 15/19 | 19/19 |
| Queries added after verification | 5/9 | 8/9 |
| Cold latency p50 / p95 (ms) | 287 / 15003 | 507 / 1349 |
| Warm latency p50 / p95 (ms) | 5 / 15005 | 6 / 507 |
| Requests cold / warm | 105 / 30 | 85 / 1 |
| Bytes downloaded | 6.57 MB | 8.09 MB |
| Peak memory | 168 MiB | 195 MiB |

Judging was tightened after independent verification: an earlier "19/19" accepted first results such as "Community Script Hook V .NET" for "Script Hook V", so it overstated. Both columns use the strict patterns. Exact queries must be first; description queries in the first five. The added queries were not all unseen: "Alternate Start" and "SKSE" came from the verification findings, and the "Alternate Start" pattern was widened to accept the real mod's "- SSE" title. "SKSE" still fails. Bytes and memory vary with background Thunderstore catalogue downloads. Raw: `results/upgrade/`.

### Search engine
22 questions over MCP (`node scripts/bench/engine-live.ts [--root <checkout>]`), cold.

| Measure | Before | After |
| --- | --- | --- |
| Right first answer | 18/22 | 22/22 |
| Latency p50 / p95 (ms) | 722 / 13542 | 1052 / 5029 |
| Response size p50 / total (bytes) | 1608 / 30550 | 1639 / 34366 |

Latency varies with site response; single runs. The larger total is mostly authors that Steam results now carry. Raw: `results/upgrade/search-*.json`.

### Thunderstore sync (recorded catalogues, network excluded)
| Game, scenario | Time before → after (ms) | Peak memory (MB) | Downloaded (MB) |
| --- | --- | --- | --- |
| valheim, first sync | 6501 → 8315 | 181 → 218 | 15.50 → 15.50 |
| valheim, unchanged | 18 → 19 | 88 → 87 | 0.00 → 0.00 |
| valheim, one chunk changed | 2346 → 196 | 158 → 134 | 15.52 → 1.17 |
| valheim, all chunks changed | 2339 → 1380 | 167 → 174 | 15.83 → 14.65 |
| lethal-company, first sync | 19805 → 22382 | 214 → 341 | 35.76 → 35.76 |
| lethal-company, unchanged | 17 → 23 | 85 → 91 | 0.00 → 0.00 |
| lethal-company, one chunk changed | 4899 → 343 | 194 → 148 | 35.77 → 1.43 |
| lethal-company, all chunks changed | 4836 → 3659 | 194 → 379 | 36.01 → 34.58 |

Method and more scenarios: [thunderstore.md](thunderstore.md). Raw: `results/upgrade/thunderstore-*.jsonl`.

### Steam
See [steam-workshop.md](steam-workshop.md).

### Not measured
Dependency correctness had no scored set; it is covered by regression tests and spot checks. Keyed and mod.io paths were not benchmarked.

## Exact names and saved choices (main 4b6ae84 → this change)

Live, keyless, one Linux container, single runs. `scripts/live/compare.ts`: 27/28 → 28/28 judged queries (SKSE on Nexus now ranks the script extender first; it still takes 2 to 3 requests, about 0.55 s cold). `scripts/bench/engine-live.ts`: 22/22 first answers before and after; median response 1639 → 1624 bytes. Sites vary between runs: one run showed a single 15 s Nexus lookup that three repeats did not reproduce.

## "fps boost" and sessions (29dd791 → this change)

Live Nexus, keyless, Blade & Sorcery, one Linux container. "fps boost": listings in the top 20 with no performance word in name or summary went from 4 (including "Boosted Gear - High School DxD") to 1; `FPS` and `performance` from 2 to 1. Repeat median 12 → 9 ms; first answer about 1 s before and after. mod.io was not benchmarked (no key in this environment).

## Version and loader filters (abbf4bb → this change)

Live, keyless, one Linux container, median of 3 cold starts. "Sodium", Fabric: 1.12.2 (Modrinth) 923 → 919 ms; 1.21.1 (Modrinth) 424 → 813 ms, the cost of up to 20 release checks; 1.21.1 all providers 1210 → 1801 ms; no filter 250 → 366 ms (no extra requests, run-to-run variation). NeoForge performance search 940 → 1176 ms; BONELAB "Fusion" 383 → 436 ms. A repeat of the same search takes a few ms. Release checks are cached for 30 minutes.

## Suggestions and duplicate listings (6ecd526 → this change)

Live on 2026-12-31. Modrinth, Thunderstore and Nexus were asked from a Linux container without keys; the CurseForge and GitHub rows come from a keyed Windows install of the older build.

| Case | Before | After |
|---|---|---|
| BONELAB "Fusion-compatible weapons", top 3 | BuildGun (prop builds), Huntsman (spider), BetterFlatPlayer (flat-screen controls) | Portal Gun mod, WeaponSling, Custom Holsters |
| Sodium at 1.12.2 Fabric | "Closest working replacement: Dozer" (background FPS limiter) | no replacement found |
| Sodium at 1.21.1 Fabric, closest by description | Lazy Chunks, Smart Particles, Tick Tweaks and others sharing only "performance" | only listings that also mention rendering |
| Sodium on Modrinth, CurseForge and GitHub | three separate projects | one project (mocked test with the live field values; not yet run live) |

The Fusion weapon results are still modest: the pool holds few weapon mods that claim Fusion support, and none was tested in the game.

After the first independent Windows run (a5e3ba2) failed two cases, the follow-up was checked from Linux without keys: Minecraft "gun mods" leads with TaCZ Zero (it was not in the results, then 17th once the most-used Modrinth matches were fetched). The first-search Sodium join and the 1.12.2 source-code leftover are covered by mocked tests until rechecked with a CurseForge key.

## Description search, judged top five (main 4f84c46 → word-pair queries)

`node scripts/bench/describe.ts [--cache <dir>] [--held-out]`: plain-words requests over MCP, keyless, without caller concepts. Each of the first five results is graded 2 (what was asked), 1 (partly) or 0, by one judge (the assistant that wrote the change) from title and summary; the score is the sum as a share of 10, averaged. Grades: `scripts/bench/describe-grades.json`. Before and after replayed the same recorded HTTP answers. The 10 held-back requests were scored but no change was designed from their results.

| Measure | Before | After |
| --- | --- | --- |
| 22 working requests, score out of 100 | 41.8 | 45.0 |
| 22 working requests with no right result in five | 8 | 6 |
| 10 held-back requests, score out of 100 | 41.0 | 41.0 |
| 10 held-back requests with no right result in five | 2 | 2 |

The gain did not show on the held-back requests. Tried and not kept (working-set score with word pairs in brackets where combined): dropping filler words (40.9 alone, 42.3), weighting coverage of the request higher (44.5), equal weight for every word (42.7), weighting popularity (29.1), ranking by the sites' own result order (39.1), ordinary ranking instead of niche for long requests (41.8 alone). Popularity and site-order runs were scored before every new result was graded, so those two understate. Raw: `results/describe-2027-01-01.json`.

### With the caller's search ideas (2027-01-02)

`--concepts` sends the four or so phrases per request in `describe-cases.json`, as an AI calling `search_mods` would. Same recorded answers where the searches overlap. The phrases were written from the request wording without mod names, but by the same assistant that had already seen the results, and it also graded them, so treat the size of the gain as optimistic.

| Score out of 100 | No ideas | With ideas |
| --- | --- | --- |
| 22 working requests, main | 41.8 | 51.8 |
| 22 working requests, word pairs | 45.0 | 52.7 |
| 10 held-back requests, main | 41.0 | 58.0 |
| 10 held-back requests, word pairs | 41.0 | 58.0 |

Raw: `results/describe-concepts-2027-01-02.json`.
