# Benchmark history

Live results depend on the sites and the network on the day. All runs used no credentials, from one Linux container, Node 22.

## 2026-12-29: provider upgrade, against main at 3b3f84d

### Providers (live, `node scripts/live/compare.ts <checkout> <out.json>`)
| Measure | Before | After |
| --- | --- | --- |
| Judged queries answered | 16/19 | 19/19 |
| Cold latency p50 / p95 (ms) | 439 / 15004 | 370 / 11196 |
| Warm latency p50 / p95 (ms) | 5 / 5018 | 5 / 8009 |
| Requests cold / warm | 79 / 20 | 71 / 16 |
| Bytes downloaded | 3.47 MB | 3.29 MB |
| Peak memory | 121 MiB | 141 MiB |

The p95 rows are the first GTA5-Mods search while its index is still being crawled. Its warm p95 is worse: the wait was lengthened to 8 s so that a named mod can be looked up directly. Raw: `results/upgrade/`.

### Search engine
22 questions over MCP (`node scripts/bench/engine-live.ts [--root <checkout>]`), cold.

| Measure | Before | After |
| --- | --- | --- |
| Right first answer | 18/22 | 22/22 |
| Latency p50 / p95 (ms) | 722 / 13542 | 220 / 5095 |
| Response size p50 / total (bytes) | 1608 / 30550 | 1608 / 33465 |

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
Dependency correctness and top-5 relevance have no scored set; they are covered by regression tests and spot checks. Keyed and mod.io paths were not benchmarked.
