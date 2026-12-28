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
| Core logic | 58 unit tests, on Windows and Linux |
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

## Development

    npm ci && npm test && npm run build
    node scripts/live/chain.ts        # the core live test
    node scripts/live/providers.ts    # every provider

MIT licensed. Sources of ideas: [NOTICE.md](NOTICE.md). Comparison with other projects: [docs/RESEARCH.md](docs/RESEARCH.md).
