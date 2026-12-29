# Thunderstore

## Catalogue sync
- The site publishes an index of gzip chunks named by the SHA-256 of their bytes. Only chunks with a hash that was never applied are downloaded; each is verified before use.
- Verified chunks stay in `thunderstore-chunks/` until the update commits, so an interrupted sync resumes. The update commits in one transaction. The very first sync of a game has nothing to protect and fills in as it reads.
- Every published version is kept (previously 12). An index built by the old format fills in its history on its next sync.
- Packages that leave the catalogue are dropped and remembered; newly deprecated ones are listed.

## Lookups
`manage_providers` with `action: "inspect"`, `provider: "thunderstore"`: `dependencies`, `manifest`, `versions`, `changes`.
`modpack` with `action: "import"` accepts an `.r2z` file or a profile code from r2modman, Thunderstore Mod Manager or Gale.
Dependency modes follow r2modman (exact for modpacks, latest otherwise). Formats were read from r2modmanPlus and Gale (only format and behaviour facts; no code copied).

## Benchmark
Recorded real catalogues from 2026-12-29 served from disk, so times exclude the network. Baseline is `3b3f84d`. Raw numbers: `results/thunderstore-sync-*.jsonl`.
Reproduce: `node scripts/live/thunderstore-bench.ts record <dir>`, then `run <dir> <repo>`.
"One changed chunk" and "all chunks changed" are modified copies of the recording (new hashes, one new version per 200 packages).

| Game | Scenario | Time (ms) | Peak memory (MB) | Requests | Downloaded (MB) |
|---|---|---|---|---|---|
| BONELAB (1 chunk) | Unchanged index | 14 → 15 | 87 → 88 | 1 → 1 | <0.01 → <0.01 |
| BONELAB (1 chunk) | One changed chunk | 100 → 83 | 101 → 98 | 2 → 2 | 0.44 → 0.44 |
| BONELAB (1 chunk) | All chunks changed | 13 → 15 | 87 → 84 | 1 → 1 | <0.01 → <0.01 |
| BONELAB (1 chunk) | First sync | 196 → 198 | 101 → 98 | 2 → 2 | 0.43 → 0.43 |
| R.E.P.O. (3) | Unchanged index | 17 → 22 | 86 → 87 | 1 → 1 | <0.01 → <0.01 |
| R.E.P.O. (3) | One changed chunk | 620 → 168 | 118 → 112 | 4 → 2 | 4.28 → 1.51 |
| R.E.P.O. (3) | All chunks changed | 616 → 252 | 120 → 115 | 4 → 3 | 4.31 → 2.81 |
| R.E.P.O. (3) | First sync | 1516 → 1750 | 145 → 154 | 4 → 4 | 4.26 → 4.26 |
| Valheim (15) | Unchanged index | 14 → 15 | 86 → 90 | 1 → 1 | <0.01 → <0.01 |
| Valheim (15) | One changed chunk | 1939 → 161 | 159 → 135 | 16 → 2 | 15.52 → 1.17 |
| Valheim (15) | All chunks changed | 1987 → 1094 | 164 → 177 | 16 → 15 | 15.83 → 14.66 |
| Valheim (15) | First sync | 5430 → 6651 | 188 → 268 | 16 → 16 | 15.50 → 15.50 |
| Lethal Company (26) | Unchanged index | 20 → 18 | 89 → 93 | 1 → 1 | <0.01 → <0.01 |
| Lethal Company (26) | One changed chunk | 4387 → 278 | 193 → 156 | 27 → 2 | 35.77 → 1.43 |
| Lethal Company (26) | All chunks changed | 4213 → 2985 | 195 → 380 | 27 → 26 | 36.01 → 34.58 |
| Lethal Company (26) | First sync | 16037 → 18832 | 201 → 351 | 27 → 27 | 35.76 → 35.76 |

## Known limitations
- **A real update usually changes every chunk.** The catalogue is ordered by update date and cut by size, so one updated package shifts all later chunks: about 15 minutes after the recording, all 45 chunks of the four games had new hashes. Chunk reuse saves downloads only when the index is unchanged or in the less common partial change. The realistic update is the "all chunks changed" row.
- First syncs cost more: Lethal Company uses more memory and stores 201k versions. The longest pause in which the server cannot answer is about 0.7 s there (about 0.1 s before), from the packages with the largest histories.
- The pack solver still treats a declared version as a minimum. Exact trees come from the `dependencies` lookup and from profile imports.
- Thunderstore publishes no replacement field. Same-name packages are suggested and labelled as unconfirmed.
- Profile code import is tested only against a mock; no real code was created, since that would upload a profile.
- Combined Thunderstore and mod.io pack planning is unchanged, and mod.io was not tested live (no key).
