# Roadmap

Goal: the most comprehensive, accurate and efficient single MCP for game modding. Priorities: search accuracy, niche discovery, compatibility, reliability, performance, small responses. Nothing is merged or published without the owner's authorization.

See also: [capabilities](CAPABILITIES.md), [limitations](LIMITATIONS.md), [benchmarks](BENCHMARKS.md).

## Done (2026-12-29, provider upgrade)
- Shared engine: large SQLite ids, name-safe spelling correction, exact and acronym matching, honest "no listing called" answers.
- Modrinth: all project types, facets, hashes, updates, dependencies, `.mrpack` import and export.
- Nexus Mods: keyless files, changelogs, requirements, collections; Vortex deployment reading.
- Steam: collection import with nested collections and requirements.
- Thunderstore: incremental catalogue sync, full version history, r2modman and Gale profile import.
- GameBanana, ModWorkshop, ModDB, GTA5-Mods, GitHub, GitLab: see the capability matrix.

## Next
1. Live checks that need keys: Nexus per-file dependencies, Steam Web API, CurseForge, mod.io.
2. Search by description: recall is keyword-bound, and only a few subjects (flashlight, dark forest, weapon handling, temperature, abandoned village) have subject-specific evidence. A judged set of 32 requests now measures this (`scripts/bench/describe.ts`). Word-level ranking changes moved it little, while caller concepts moved it a lot (41 to 58 on the held-back requests). Next: get calling AIs to send concepts reliably, then consider an optional embedding model.
3. Pack building: theme words steer weakly (a "snowy" pack still needs the caller to name categories). Check contradictions such as desert content in a snow pack.
4. A larger judged set, ideally with a second judge.
5. Parked earlier: 100-mod Fabric bisection, example packs.

Windows packaging: a standalone program and installer are built by CI. Open: code signing (needs a certificate), ARM64 and macOS builds, automatic updates.

The beginner setup and authentication app is developed separately.
