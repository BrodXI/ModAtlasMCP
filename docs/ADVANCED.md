# Advanced use and technical notes

For the basics, start with the [README](../README.md).

## Test status

| Part | Tested how |
|---|---|
| Find, better option, best source | live, 12 mods in 9 games, from an empty data folder: [results](results/chain.md) |
| Each provider | live, 12 checks each: [results](results/providers.md) |
| Windows install, update, uninstall, key encryption | on Windows in CI |
| Core logic | 220 tests (2 skipped), run on Linux for this upgrade; CI also runs Windows |
| Pack building and export | live for Lethal Company, BONELAB, Minecraft and Project Zomboid. Exports were checked for format, not imported into the managers |
| Running a pack | a small Fabric server pack loaded fully, up to the EULA. **A generated 100-mod pack did not start**: one mod in it is broken in a way no metadata reveals. Test a pack before relying on it |
| BepInEx and MelonLoader launching | not tested, needs the games |

**Not tested for lack of a key:** CurseForge search, all of mod.io, Steam's official search. GitHub release lookups were blocked in the test environment. The code exists; treat it as unproven.

## Limits

- Alternatives are matched by description. The server cannot know which mod is more fun.
- "Likely original" rests on repository ownership and upload dates. Where a site hides both, it can be wrong.
- The first question about a large Thunderstore game downloads its catalogue once (about 20 s for Lethal Company).
- GTA5-Mods and ModDB are only partly indexed, because their rules forbid automated search.
- Steam and Nexus slow down heavy use; anything not read is reported as unknown.

## Importing packs and provider reads

`modpack` with `action: "import"` saves a pack from a Steam Workshop collection, a `.mrpack` file, or an r2modman or Gale profile (file or code). `manage_providers` with `action: "inspect"` and no `operation` lists a site's detail reads.

Tracking: [roadmap](ROADMAP.md), [capabilities](CAPABILITIES.md), [limitations](LIMITATIONS.md), [benchmarks](BENCHMARKS.md).

## CurseForge and mod.io operations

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

Read the [baseline feature comparison](PROVIDER-UPGRADE-PARITY.md), [CurseForge Core operations](atlas-cf-core.md), [keyless CurseForge scope](atlas-cf-keyless.md), and [mod.io authentication](atlas-modio-auth.md). Provider content is untrusted and compatibility (e.g. BONELAB Fusion, Quest, patch versions) is only confirmed when evidence supports it. No account publishing or automated install is added.

## Development

npm ci && npm test && npm run build
    node scripts/live/chain.ts        # the core live test
    node scripts/live/providers.ts    # every provider

Sources of ideas: [NOTICE.md](../NOTICE.md). Comparison with other projects: [docs/RESEARCH.md](RESEARCH.md).
