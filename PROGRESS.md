# Progress

For whoever continues. User docs start at README.md.

Current focus, set by the user: find mods, check for better alternatives, compare the same mod across providers, give one best result. Live test: `scripts/live/chain.ts`.

Done: providers, database, search, ranking, best-option chain, static analysis, solver, exports, scan, crash, runtime, server (12 tools), CLI, HTTP, settings page, skill, Windows installer, CI, docs.

Parked:
- `scripts/live/bench.ts` is written but was never run; there are no published benchmarks.
- Bisection on a real 100-mod Fabric pack: it now follows the original failure and carries archive-declared dependencies, but the last live run was stopped by its time limit before finishing. Suspect: Snow Accumulation (invalid server entry point).
- Example packs, comparison against running the other MCP servers, and the two independent review rounds.
- Blocked on keys: CurseForge, mod.io, Steam Web API.
