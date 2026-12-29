# Mod Atlas

One MCP server and one skill that let an AI find game mods, check whether something better exists, and tell you which site to get them from.

> "What's the best way to get Farmer's Delight on Fabric 1.21.1?"
> The original has no Fabric version for 1.21.1. Get **Farmer's Delight Refabricated** from Modrinth, 1.21.1-3.3.6. Five listings compared.

Install: [docs/INSTALL.md](docs/INSTALL.md). On Windows, download the repository and double-click `installer\install.cmd`.

## What it does

1. **Finds mods** by name (typos are fine) or by a described experience, on every site that carries the game.
2. **Looks for something better.** It proposes a replacement only for a stated reason: the mod is discontinued, does not fit your version, or was left behind. Otherwise it lists the closest alternatives and leaves the judgment to you and the AI.
3. **Compares the same mod across sites**: original or copy, newest version that fits, checksums, dependencies. It then names one listing. Download counts do not influence that choice.

It also researches single mods, checks compatibility by reading files without running them, builds and exports modpacks, scans installed mods and reads crash logs.

## Status

| Part | Tested how |
|---|---|
| Find, better option, best source | live, 12 mods in 9 games, from an empty data folder: [results](docs/results/chain.md) |
| Each provider | live, 12 checks each: [results](docs/results/providers.md) |
| Windows install, update, uninstall, key encryption | on Windows in CI |
| Core logic | 220 tests (2 skipped), run on Linux for this upgrade; CI also runs Windows |
| Pack building and export | live for Lethal Company, BONELAB, Minecraft and Project Zomboid. Exports were checked for format, not imported into the managers |
| Running a pack | a small Fabric server pack loaded fully, up to the EULA. **A generated 100-mod pack did not start**: one mod in it is broken in a way no metadata reveals. Test a pack before relying on it |
| BepInEx and MelonLoader launching | not tested, needs the games |

**Not tested for lack of a key:** CurseForge search, all of mod.io, Steam's official search. GitHub release lookups were blocked in the test environment. The code exists; treat it as unproven.

## Games and providers

| Game | Providers |
|---|---|
| Lethal Company, R.E.P.O., Valheim | Thunderstore, Nexus, others |
| BONELAB | Thunderstore, mod.io (key) |
| Minecraft | Modrinth, CurseForge (key), GitHub, GitLab |
| Project Zomboid, Garry's Mod | Steam Workshop, others |
| Skyrim, Fallout 4 | Nexus, ModDB, GameBanana |
| GTA V | GTA5-Mods, Nexus |
| Blade & Sorcery, PAYDAY 2 and others | Nexus, mod.io, ModWorkshop, GameBanana |

Other games are looked up on the sites when you name them. `manage_providers` with a game shows exactly what is used.

## Limits

- Alternatives are matched by description. The server cannot know which mod is more fun.
- "Likely original" rests on repository ownership and upload dates. Where a site hides both, it can be wrong.
- The first question about a large Thunderstore game downloads its catalogue once (about 20 s for Lethal Company).
- GTA5-Mods and ModDB are only partly indexed, because their rules forbid automated search.
- Steam and Nexus slow down heavy use; anything not read is reported as unknown.

## Importing packs and provider reads

`modpack` with `action: "import"` saves a pack from a Steam Workshop collection, a `.mrpack` file, or an r2modman or Gale profile (file or code). `manage_providers` with `action: "inspect"` and no `operation` lists a site's detail reads.

Tracking: [roadmap](docs/ROADMAP.md), [capabilities](docs/CAPABILITIES.md), [limitations](docs/LIMITATIONS.md), [benchmarks](docs/BENCHMARKS.md).

## Development

    npm ci && npm test && npm run build
    node scripts/live/chain.ts        # the core live test
    node scripts/live/providers.ts    # every provider

MIT licensed. Sources of ideas: [NOTICE.md](NOTICE.md). Comparison with other projects: [docs/RESEARCH.md](docs/RESEARCH.md).

## CurseForge and mod.io provider upgrade (development candidate)

Use the existing `manage_providers` tool for direct, bounded provider operations. There is still one MCP server and no additional tool or background process. Examples:

```json
{"action":"inspect","provider":"curseforge","operation":"lookup","provider_args":{"locator":"https://www.curseforge.com/minecraft/mc-mods/journeymap"}}
{"action":"inspect","provider":"curseforge","operation":"author","provider_args":{"locator":"MysticDrew","limit":10}}
{"action":"inspect","provider":"curseforge","operation":"search","provider_args":{"gameId":432,"query":"temperature","gameVersion":"1.21.1","loader":"fabric","pageSize":20}}
{"action":"inspect","provider":"modio","operation":"topGames","provider_args":{"limit":10}}
{"action":"inspect","provider":"modio","operation":"lookup","provider_args":{"locator":"https://mod.io/g/bonelab/m/labyrinth-campaign"}}
{"action":"validate","provider":"modio"}
```

Use an exact provider game ID discovered by the `games` view for numeric-ID operations. `search_mods` also accepts optional `tags`, `category`, `class_id`, `platform`, and `provider_sort` with filters supported by the selected provider. `provider_args` only supports documented, bounded read parameters; it never accepts credentials, arbitrary URLs/endpoints, or write requests. Use local credential setup with a legitimate API key/token; do not paste secrets in chat. For mod.io the configured official game/user-specific API origin may be needed. Credential validation distinguishes missing, invalid, expired and network-blocked states.

Without a key, CurseForge public project/author lookups are available through CFWidget when it responds. Use `remember_locator`/`forget_locator` for explicitly chosen local project locators and bounded fuzzy lookup; this is not a full anonymous catalogue. mod.io has limited previously verified public-history discovery; on a fresh profile no general anonymous search is available. Origin restrictions, blocked requests, partial metadata and missing dependency evidence are explicit. CurseForge API/CFWidget payloads are not cached or persisted; saved packs cannot embed restricted CF data under default terms, but interactive research/compatibility remain available. Existing data is not deleted. mod.io API benchmarking and bulk crawling are not performed; benchmark fixtures are simulated and live credentialed QA needs appropriately authorized access.

Read the [baseline feature comparison](docs/PROVIDER-UPGRADE-PARITY.md), [CurseForge Core operations](docs/atlas-cf-core.md), [keyless CurseForge scope](docs/atlas-cf-keyless.md), and [mod.io authentication](docs/atlas-modio-auth.md). Provider content is untrusted and compatibility (e.g. BONELAB Fusion, Quest, patch versions) is only confirmed when evidence supports it. No account publishing or automated install is added.
