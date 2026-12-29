# Provider capability matrix

Verified against the code on 2026-12-29. "Filters" are the ones a search really enforces; sites that cannot enforce a requested filter are skipped rather than returning unfiltered results. "Reads" are `manage_providers` `inspect` operations.

| Provider | Access | Search | Filters | Versions | Changelog | Reads |
| --- | --- | --- | --- | --- | --- | --- |
| Modrinth | open | live | category, tags, sort | yes | yes | catalogue, versions, dependencies, gallery, identify, updates, vocabulary |
| Nexus Mods | open; key for more | live | category, tags, sort | yes | yes | games, files, requirements, file_dependencies (key), collections, collection |
| Steam Workshop | open; key for more | live | tags, sort | current only | yes | collection, item, history |
| Thunderstore | open | local full catalogue | none | full history | yes | dependencies, manifest, versions, changes |
| CurseForge | key for catalogue | live | category, class, sort, tags | yes | yes | (catalogue operations of its own) |
| mod.io | key or token | live | category, platform, sort, tags | yes | yes | (catalogue operations of its own) |
| GameBanana | open | live | category, sort | yes | yes | games, categories, browse, files |
| ModWorkshop | open | live | category, tags, sort | yes | yes | categories, tags |
| ModDB | open | partial index, plus name or link lookup | none | listed downloads | no | none |
| GTA5-Mods | open | partial index, plus name lookup | none | yes | no | none |
| GitHub | open; token for more | live | none | releases | yes | none |
| GitLab | open; token for more | live | none | releases, else tags | yes | none |

Pack import: Steam collections, `.mrpack`, r2modman/Gale profiles. Pack export: r2modman, `.mrpack`, CurseForge, Project Zomboid server, universal.

## Compared with other mod MCP servers

Gaps found before this work, and where they stand. References were read for behaviour only; no code was copied.

| Area | Reference | Before | Now |
| --- | --- | --- | --- |
| Modrinth project types, facets, hashes | justinscott12/modrinth-mcp (MIT), TejasLamba2006/modrinth-kit (MIT) | mods only | covered |
| `.mrpack` import | Modrinth format documentation | missing | covered |
| Nexus files, changelogs, collections | iheanyi/nexusmods-mcp (MIT), UberMorgott/nexusmods-mcp-server (CC BY-NC 4.0, no reuse) | partial | covered; per-file dependencies need a key |
| Nexus browser-session download | UberMorgott/nexusmods-mcp-server | missing | deliberately not built |
| GameBanana categories and files | mrfentmen/gamebanana-mcp, GlossMod/gamebanana-mcp (no licence) | missing | covered |
| Thunderstore history and profiles | r2modmanPlus (MIT), Gale (GPL-3.0, formats only) | partial | covered |
| Mod Organizer 2 profiles | | reads `modlist.txt` | unchanged; no deeper profile or deployment reading |
| Account actions (subscribe, upload, endorse) | various | missing | out of scope (read-only) |
