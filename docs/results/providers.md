# Live provider results

Run 2026-12-28T03:36Z by `scripts/live/providers.ts`. Every cell is a real request to the service, except the two marked "local": outages and rate limits were simulated with a local server so the services were not abused. BLOCKED means a missing credential or an access limit, not success.

| provider | index sync | exact name | broad category | niche concept | misspelled query | version lookup | dependency retrieval | alternatives | game filtering | missing credentials | rate limiting (local) | provider downtime (local) | cold / warm cache |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| thunderstore | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | PASS |
| modrinth | n/a | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | PASS |
| curseforge | n/a | BLOCKED | BLOCKED | BLOCKED | BLOCKED | PASS | BLOCKED | BLOCKED | BLOCKED | PASS | PASS | PASS | BLOCKED |
| nexus | n/a | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| steam | n/a | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| modio | n/a | BLOCKED | BLOCKED | BLOCKED | BLOCKED | BLOCKED | BLOCKED | BLOCKED | BLOCKED | PASS | PASS | PASS | BLOCKED |
| moddb | PASS | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | n/a | PASS | PASS | PASS |
| github | n/a | PASS | PASS | PASS | PASS | BLOCKED | n/a | BLOCKED | PASS | n/a | PASS | PASS | PASS |
| gitlab | n/a | PASS | PASS | PASS | PASS | FAIL | n/a | PASS | PASS | PASS | PASS | PASS | PASS |
| modworkshop | n/a | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | n/a | PASS | PASS | PASS |
| gamebanana | n/a | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | n/a | PASS | PASS | PASS |
| gta5mods | PASS | PASS | PASS | PASS | PASS | FAIL | n/a | FAIL | PASS | n/a | PASS | PASS | PASS |

## thunderstore

- index sync: **PASS** (22284 ms). 52888 mods indexed
- exact name: **PASS** (8 ms). Mimics
- broad category: **PASS** (34 ms). 5 results, e.g. CopyCat
- niche concept: **PASS** (52 ms). MirageWalkieTalkie; SkinwalkersCompat; CopyCat
- misspelled query: **PASS** (4 ms). "Mimcs" -> Mimics
- version lookup: **PASS** (0 ms). 12 for lethal-company/x753-Mimics, newest 2.7.4
- dependency retrieval: **PASS** (0 ms). 1: BepInEx-BepInExPack
- alternatives: **PASS** (637 ms). NightShift; BeaconAnglers
- game filtering: **PASS** (33 ms). all 171 are Lethal Company
- missing credentials: **n/a** (0 ms). no credential exists for this provider
- rate limiting (local): **PASS** (64 ms). answered from the local index
- provider downtime (local): **PASS** (66 ms). answered from the local index
- cold / warm cache: **PASS** (65 ms). 33 ms first, 32 ms repeated

## modrinth

- exact name: **PASS** (363 ms). Sodium
- broad category: **PASS** (56 ms). 20 results, e.g. 3D Placeable Food
- niche concept: **PASS** (557 ms). Ice Age Survival; The Buran; Seasons
- misspelled query: **PASS** (108 ms). "Sodum" -> Sodium
- version lookup: **PASS** (68 ms). 125 for Ae6qoBj3, newest 2.4.0+1.21.1
- dependency retrieval: **PASS** (1 ms). Ae6qoBj3 needs P7dR8mSH, 9TbXlAut, TYRF9nUy and 4 more
- alternatives: **PASS** (116 ms). Scorchful; Ice Age Survival
- game filtering: **PASS** (77 ms). all 126 are Minecraft
- missing credentials: **n/a** (0 ms). no credential exists for this provider
- rate limiting (local): **PASS** (354 ms). search survived; reported: the site asked for fewer requests; waiting 240s before asking again
- provider downtime (local): **PASS** (496 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (26 ms). 12 ms first, 14 ms repeated

## curseforge

- exact name: **BLOCKED** (31 ms). auth: CurseForge needs a free API key (console.curseforge.com)
- broad category: **BLOCKED** (0 ms). auth: CurseForge needs a free API key (console.curseforge.com)
- niche concept: **BLOCKED** (37 ms). needs a key
- misspelled query: **BLOCKED** (2 ms). needs a key
- version lookup: **PASS** (600 ms). 4230 for 238222, newest 32.5.0.18 for NeoForge 26.4.1
- dependency retrieval: **BLOCKED** (38 ms). the keyless source has no dependency data
- alternatives: **BLOCKED** (16 ms). needs a key
- game filtering: **BLOCKED** (2 ms). needs a key
- missing credentials: **PASS** (0 ms). clear message: CurseForge needs a free API key (console.curseforge.com)
- rate limiting (local): **PASS** (14 ms). search survived; reported: needs a credential (curseforge)
- provider downtime (local): **PASS** (15 ms). search survived; reported: needs a credential (curseforge)
- cold / warm cache: **BLOCKED** (5 ms). needs a key

## nexus

- exact name: **PASS** (1151 ms). Epic Loot
- broad category: **PASS** (779 ms). 25 results, e.g. Naomi's farm
- niche concept: **PASS** (1122 ms). Seasons FIX; SteadyFlames; VikingSeasons
- misspelled query: **PASS** (1540 ms). "Epic Lot" -> Epic Loot
- version lookup: **PASS** (478 ms). 148 for valheim/387, newest 0.16.4
- dependency retrieval: **PASS** (1 ms). valheim/387 needs BepInEx, JsonDotNet, Jotunn
- alternatives: **PASS** (1869 ms). EpicLoot_LuckTrinket; Enchanting Satchel for Epic Loot Ingredients
- game filtering: **PASS** (847 ms). all 132 are Valheim
- missing credentials: **PASS** (788 ms). works without one
- rate limiting (local): **PASS** (492 ms). search survived; reported: the site asked for fewer requests; waiting 240s before asking again
- provider downtime (local): **PASS** (507 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (36 ms). 19 ms first, 17 ms repeated

## steam

- exact name: **PASS** (1377 ms). Brita's Weapon Pack
- broad category: **PASS** (978 ms). 20 results, e.g. Cold Winters
- niche concept: **PASS** (1692 ms). Project Frostbite - v0.8.5 Alpha; Invernal; Extreme Seasons, Frostbite & Hyperthermia RU/EN
- misspelled query: **PASS** (894 ms). "Britas Wepon Pack" -> Brita's Weapon Pack
- version lookup: **PASS** (414 ms). 1 for 2460154811, newest 2023-03-13 (Workshop has one current version)
- dependency retrieval: **PASS** (399 ms). 2200148440 needs Arsenal[26] GunFighter Mod [2.0], Mod Options (Build 41)
- alternatives: **PASS** (1907 ms). [B42 MP] Sweat & Temperature Control (Fitness & Strength); Project Frostbite - v0.8.5 Alpha
- game filtering: **PASS** (3046 ms). all 138 are Project Zomboid
- missing credentials: **PASS** (607 ms). works without one
- rate limiting (local): **PASS** (480 ms). search survived; reported: the site asked for fewer requests; waiting 240s before asking again
- provider downtime (local): **PASS** (502 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (232 ms). 118 ms first, 114 ms repeated

## modio

- exact name: **BLOCKED** (27 ms). auth: mod.io needs an API key or read token (mod.io/me/access)
- broad category: **BLOCKED** (0 ms). auth: mod.io needs an API key or read token (mod.io/me/access)
- niche concept: **BLOCKED** (2 ms). needs a key
- misspelled query: **BLOCKED** (1 ms). needs a key
- version lookup: **BLOCKED** (0 ms). nothing to look up without a key
- dependency retrieval: **BLOCKED** (0 ms). nothing to look up without a key
- alternatives: **BLOCKED** (0 ms). needs a key
- game filtering: **BLOCKED** (1 ms). needs a key
- missing credentials: **PASS** (0 ms). clear message: mod.io needs an API key or read token (mod.io/me/access)
- rate limiting (local): **PASS** (9 ms). search survived; reported: needs a credential (modio)
- provider downtime (local): **PASS** (10 ms). search survived; reported: needs a credential (modio)
- cold / warm cache: **BLOCKED** (2 ms). needs a key

## moddb

- index sync: **PASS** (1682 ms). 47 mods indexed (front listing pages only, as robots.txt allows)
- exact name: **PASS** (2 ms). Atomic Nights
- broad category: **PASS** (1 ms). 1 results, e.g. Atomic Nights
- niche concept: **PASS** (2 ms). Atomic Nights
- misspelled query: **PASS** (1 ms). "Atoic Nights" -> Atomic Nights
- version lookup: **PASS** (187 ms). 3 for mods/atomic-nights, newest Funky Launcher 0.2.1
- dependency retrieval: **n/a** (0 ms). the platform has no dependency data
- alternatives: **PASS** (332 ms). A Better World - Huge New World and Quest Mod; Brotherhood Of Steel Overhaul
- game filtering: **PASS** (1 ms). all 1 are Fallout 4
- missing credentials: **n/a** (0 ms). no credential exists for this provider
- rate limiting (local): **PASS** (31 ms). answered from the local index
- provider downtime (local): **PASS** (31 ms). answered from the local index
- cold / warm cache: **PASS** (2 ms). 1 ms first, 1 ms repeated

## github

- exact name: **PASS** (856 ms). ValheimPlus
- broad category: **PASS** (880 ms). 20 results, e.g. MassFarming
- niche concept: **PASS** (1347 ms). Seasons; valheim
- misspelled query: **PASS** (287 ms). "ValheimPlsu" -> ValheimPlus
- version lookup: **BLOCKED** (112 ms). auth: HTTP 403: {"message":"GitHub access to this repository is not enabled for this session. If this is the new name of a repository that this session has,
- dependency retrieval: **n/a** (0 ms). the platform has no dependency data
- alternatives: **BLOCKED** (204 ms). auth: HTTP 403: {"message":"GitHub access to this repository is not enabled for this session. If this is the new name of a repository that this session has,
- game filtering: **PASS** (1202 ms). all 8 are Valheim
- missing credentials: **n/a** (0 ms). a credential is present in this environment
- rate limiting (local): **PASS** (393 ms). search survived; reported: the site asked for fewer requests; waiting 60s before asking again
- provider downtime (local): **PASS** (1274 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (20 ms). 10 ms first, 10 ms repeated

## gitlab

- exact name: **PASS** (1014 ms). Cobblemon
- broad category: **PASS** (851 ms). 18 results, e.g. Cobblemon
- niche concept: **PASS** (286 ms). ToughAsNails
- misspelled query: **PASS** (1329 ms). "Cobblmon" -> Cobblemon
- version lookup: **FAIL** (165 ms). error: no versions
- dependency retrieval: **n/a** (0 ms). the platform has no dependency data
- alternatives: **PASS** (4234 ms). Cobblemon Jack Fork; Cobblemon Vocalized
- game filtering: **PASS** (809 ms). all 25 are Minecraft
- missing credentials: **PASS** (751 ms). works without one
- rate limiting (local): **PASS** (1152 ms). search survived; reported: HTTP 429: rate limited
- provider downtime (local): **PASS** (1178 ms). search survived; reported: HTTP 500
- cold / warm cache: **PASS** (8 ms). 4 ms first, 4 ms repeated

## modworkshop

- exact name: **PASS** (740 ms). [superBLT] Saints Row: The Third - The Belgian Problem
- broad category: **PASS** (564 ms). 20 results, e.g. Weapon Rebalancing
- niche concept: **PASS** (1899 ms). MGS stealth music replacement; Countefeit Stealth 2026; GazAdventures Detection Sound
- misspelled query: **PASS** (1148 ms). "SuperBTL" -> SuperBLT for Linux
- version lookup: **PASS** (351 ms). 1 for 21609, newest waffle
- dependency retrieval: **n/a** (1834 ms). the first 7 mods declare none
- alternatives: **PASS** (2032 ms). Weird Songs Pack (Heist Music); NIKKE Maria-N Heist & Menu Songs
- game filtering: **PASS** (1122 ms). all 102 are PAYDAY 2
- missing credentials: **n/a** (0 ms). no credential exists for this provider
- rate limiting (local): **PASS** (447 ms). search survived; reported: the site asked for fewer requests; waiting 240s before asking again
- provider downtime (local): **PASS** (513 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (60 ms). 31 ms first, 28 ms repeated

## gamebanana

- exact name: **PASS** (1528 ms). Scattergun skin
- broad category: **PASS** (1607 ms). 14 results, e.g. Detailed Payload Icons
- niche concept: **PASS** (2043 ms). Big Damage Numbers & Hud Combat Text; Zoo Animal Menu Backgrounds; Improved Standard HUD
- misspelled query: **PASS** (410 ms). "scatergun" -> Hecatia Scattergun
- version lookup: **PASS** (474 ms). 1 for 353270, newest r34
- dependency retrieval: **n/a** (0 ms). 353270 declares none; the field was read without error
- alternatives: **PASS** (1485 ms). Team-Colored Scattergun; Giygas Scattergun - 2023 Remake
- game filtering: **PASS** (12 ms). all 29 are Team Fortress 2
- missing credentials: **n/a** (0 ms). no credential exists for this provider
- rate limiting (local): **PASS** (443 ms). search survived; reported: the site asked for fewer requests; waiting 120s before asking again
- provider downtime (local): **PASS** (1031 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (6 ms). 3 ms first, 3 ms repeated

## gta5mods

- index sync: **PASS** (87279 ms). 982 mods indexed
- exact name: **PASS** (27 ms). Lively World - Traffic Stuff Update
- broad category: **PASS** (24 ms). 5 results, e.g. Übermacht Rheinland (Civilian + Police) | [SP/FiveM]
- niche concept: **PASS** (8 ms). Realistic Surf and Boards; matt's Authentic Euphoria Overhaul; Realism SFX [SP/FiveM]
- misspelled query: **PASS** (9 ms). "Livly World - Traffic Stuff Update" -> Lively World - Traffic Stuff Update
- version lookup: **FAIL** (0 ms). rate_limit: the site asked for fewer requests; waiting 1s before asking again
- dependency retrieval: **n/a** (0 ms). the platform has no dependency data
- alternatives: **FAIL** (0 ms). rate_limit: the site asked for fewer requests; waiting 1s before asking again
- game filtering: **PASS** (2 ms). all 9 are Grand Theft Auto V
- missing credentials: **n/a** (0 ms). no credential exists for this provider
- rate limiting (local): **PASS** (2 ms). answered from the local index
- provider downtime (local): **PASS** (3 ms). answered from the local index
- cold / warm cache: **PASS** (3 ms). 1 ms first, 2 ms repeated
