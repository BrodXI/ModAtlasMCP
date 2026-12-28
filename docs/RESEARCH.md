# Existing projects, and what Mod Atlas took from them

All repositories below exist and their source was read. "Tools" is the number of MCP tools found in the source. Their features were judged from code; the servers themselves were not run, so this is not a measured comparison.

| Project | Covers | Tools | Licence | Strongest part |
|---|---|---|---|---|
| modwrench | Nexus, local mod tooling | 58 | MIT | keyless Nexus GraphQL search |
| modhelper-mcp | mod development helpers | 81 | MIT stated in package.json only | breadth |
| nexus-mcp | Nexus | 140 | MIT | complete Nexus coverage |
| vortex-mcp | Vortex | not counted | GPL-3.0 | live Vortex state |
| curseforge-mcp-server | CurseForge | 26 | MIT stated in package.json only | CurseForge files and changelogs |
| modrinth-mcp | Modrinth | 7 | MIT | small and clear |
| steam-mcp | Steam | 45 | CC BY-ND 4.0 | Workshop queries |
| modlens-mcp | Minecraft jar inspection | not counted | MIT | static mod analysis |
| mc-modpack-mcp | Minecraft packs | 11 | MIT | pack building |
| packwiz | Minecraft packs (not MCP) | - | MIT | lockfiles |
| Pakku | Minecraft packs (not MCP) | - | EUPL-1.2 | multi-platform packs |
| r2modmanPlus | Thunderstore manager (not MCP) | - | MIT | profile format |

Also found: PackWarden (Thunderstore packs), mcmodding-mcp and minecraft-mcp (Minecraft development docs), ValheimMCP. No MCP that really searches GameBanana was found.

## Coverage

| Capability | Mod Atlas | Where else it was seen |
|---|---|---|
| Search across providers in one call | yes, 12 | none of the above |
| Describe an experience instead of a name | yes | none of the above |
| Same mod across providers, original or copy | yes | none of the above |
| Nexus without a key | yes | modwrench |
| Jar and mixin inspection | yes | modlens-mcp |
| BepInEx, MelonLoader and Harmony inspection | yes | none of the above |
| Minecraft pack building | yes | mc-modpack-mcp, packwiz, Pakku |
| Packs for other games | yes | PackWarden (Thunderstore) |
| Controlling Vortex | no, reads its folders | vortex-mcp |
| Nexus account actions (endorse, track) | no | nexus-mcp |

## Access rules found

- Nexus GraphQL v2 answers searches without a key. Downloads stay on the site.
- GTA5-Mods and ModDB forbid automated search in robots.txt. Mod Atlas reads only listing pages they allow, so coverage there is partial.
- ModDB sometimes answers with a bot challenge. That is reported, never worked around.
- Steam limits page reads. Mod Atlas backs off for the whole site and marks what it could not read as unknown.
