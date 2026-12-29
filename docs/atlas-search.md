# Search and dependency evidence

## Before implementation: comparison at 891eecdb

| Reference (inspected file) | Useful capability | ModAtlas baseline / decision |
|---|---|---|
| ModWrench, MIT, `packages/modio/src/register.ts` | Game-scoped search, statistics, file and dependency reads | Keep unified, read-only discovery. A field saying multiplayer is not proof of Fusion. |
| modhelper-mcp, license not declared, `modhelper_mcp/clients/curseforge.py` | Game paging, parameterized provider searches | Use read-only semantics; no code reuse. |
| PrismLauncher MCP, MIT, `src/crosscheck.ts` | Crossreferences slugs/installed file evidence | Slug similarity or descriptions alone must not collapse unrelated projects. Do not implement install operations here. |
| the-mod-index, AGPL-3.0, README/index model | Linked project identities, not binary distribution | Do not import the dataset; explicit corroboration only. |
| MultiMC MCP, Apache-2.0, `src/multimc_mcp/resolver.py` | Resolves IDs/URLs, intersects actual game/loader releases | Keep target-specific file selection and respect provider-pinned dependency release IDs. |
| HMCL-MCP, no declared repo license, `src/modpack/curseforge.ts` | Search/release summaries for launcher UI | Read-only metadata suitable; launcher management intentionally omitted. |
| [packwiz](https://github.com/packwiz/packwiz/blob/170b22d785959dda5876b54b7f16e1b807a57fb6/modrinth/install.go), MIT | Separates project from version identifiers | Distinct release pins in graph solving, no installer embedded. |

All changes independently written. No third-party source or catalogs vendored.

## What the evidence means

- One provider ID identifies one project. To fold two sites together, title, game and credited author must match, and where both listings publish a repository it must be the same one. Titles ignore spacing and a bracketed acronym that only repeats them. Ambiguous same-site IDs stay separate even if all those fields match. A suffix, same slug, similar name/author or copied summary alone is insufficient. An explicit unofficial-port/reupload statement is attributed to its listing; dates or popularity alone never establish the original author.
- The search pipeline recognizes domain terms before spelling correction, including "pitch black" (formerly silently corrected to "pitch block"). Specific subjects receive extra weight; unrelated mods do not fill a missing result. Partial matches say which requirement lacks evidence. Explicit load/version fields take precedence over an unambiguous Minecraft target in a natural-language request.
- "Supports Fusion" is **author-declared**, not runtime-verified. A Fusion tag/mention alone is **inferred/unconfirmed**, ordinary multiplayer or absent evidence **unknown**, and a negative declaration **contradicted**. A dark-looking label does not prove pitch-black rendering. A project listing version and loader separately does not confirm a file for their combination; file-level evidence must establish the pair. Platform/patch compatibility must come from actual provider build metadata; Quilt support is unknown if only Fabric is listed.
- File-level pins, required/optional-if-present and incompatible edges participate in recursive solving. Optional edges do not install a mod. Incomplete provider data, external/unresolved references and unsupported version predicates are diagnostics; cycles may be valid dependency graphs but are identified as having no strict dependency-first order. The default graph budget is 512 projects and 20,000 decisions per solve. Unrecognized incompatible-version predicates conservatively block co-selection.
- Deprecated and self-described discontinued releases are separate from stale update timestamps. No update for two years is an inactivity observation, not proof of abandonment. Finding a successor takes an original project or a purpose; no unscoped promise of a "better" mod.
- A keyless search with no local public records is not a global zero. Provider fallback marks partial/stale data and communicates errors. Generic DB and semantic caching exclude CurseForge and mod.io listing data. The optional external embedder only sees permitted provider summaries; queries derived by ModAtlas from restricted provider records skip embeddings.
- These exact modes are conservative: unrelated usernames/renamed projects without independently corroborated identity remain separate; unverifiable ports are not automatically linked or rejected. Cross-provider artifact matching or curated links could expand coverage in a later phase. No runtime play testing, definitive creative authorship, or game-build compatibility is inferred from prose.

## Evaluation at integration

The reproducible test runs real parsing, provider routing, indexing policy, ranking and output assembly against controlled fake provider responses; the network and provider availability are not tested by this fixture. Six queries with named topics selected the expected top candidate in 6/6: Fusion flashlight, pitch-black forest map, weapon handling, Fabric 1.21.1 temperature, abandoned villages, and a maintained replacement for a discontinued **temperature** mod. The separate unspecified replacement request returns a clarification. Fixtures also cover lookalike authors, same-name reuploads/ports, unknown/cycle/pin cases, external-embedding isolation and non-persistence. Run `node --test test/atlas-search.test.ts`.

**Live relevance spot check, not a performance benchmark or verification in-game:** cold isolated indexes with identical Minecraft 1.21.1 Fabric constraints, Modrinth and BONELAB Thunderstore source controls. Samples and catalog ordering vary. No provider account or private credentials used.

| Request | Baseline response | After | Interpretation |
|---|---|---|---|
| Survival temperature | Ice Age Survival, Lous temperature, Rot Timer | Ice Age Survival, Real Temperature, Scorchful | Framework-only/food decay no longer occupy top three. Inspect [Ice Age Survival](https://modrinth.com/mod/ice-age-survival) or stable ID OKxUBbbG. |
| Abandoned villages | Zombie Horses From Abandoned Villages, qrafty's Halloween Villages, Better Villages | Zombie Horses From Abandoned Villages, FrostBound, qrafty's Halloween Villages | Exact subject first; FrostBound's description only attests to abandoned settlements among broader winter features. Project tHIgRTL7 specifically changes mobs in zombie villages. |
| BONELAB flashlight + Fusion | WarLab, ModKeeper, DynamicSpiderMan | No qualifying result in sampled Thunderstore listings | An honest miss; no actual test for Fusion. A separate mod.io catalog query may yield different results. |
| BONELAB pitch-black forest | AvatarSFXPlus, TheContractor, FusionPersonalBlock; black corrected to block | No qualifying result in sampled listings | No visual inspection of a map; do not assert a truly black forest was found. |
| BONELAB realistic weapon handling | Mechanical Weapon Jamming, Frozns Recoil, mossysmod | Frozns Recoil, Mechanical Weapon Jamming, Ragdoll Reload | Titles more specific; this was a partial Thunderstore response because the baseline DB driver could not represent a large SQLite rowid. Independent QA supplied a separate DB fix. |
| Maintained alternative, no original or purpose supplied | Not a meaningful live benchmark | Clarification before any requests | A named replacement must be tested separately; a maintenance date alone is not a recommendation. |

These search controls do not claim live credentialed CurseForge/mod.io provider coverage. Do not benchmark mod.io's service without permission. Full provider integration/cache benchmarks and live/blocked status are reported separately.

## Name lookup and typo rules

- `src/discovery/names.ts` scores a title against a typed name. 0.95 and above means the listing is what the name refers to: the same title, the title before a subtitle or version, an acronym that the title spells out, or a base or framework of that name. A name plus other words is an add-on and is capped at 0.77. When nothing reaches 0.95 the answer says that no listing is called that.
- A spelling suggestion is searched beside the typed words and never replaces them. It is dropped when a listing uses the typed word. Words under 8 letters may differ by one letter, so "minerva" is not "mierda".

## Measuring

`node scripts/bench/engine-live.ts` asks 22 name lookups of the live services from an empty data folder; `--root <checkout>` measures another checkout with the same questions. Results against 3b3f84d are in `docs/results/engine-baseline.json` and `engine-after.json`. These are single live runs, so timings vary with the network and each site's pacing.
