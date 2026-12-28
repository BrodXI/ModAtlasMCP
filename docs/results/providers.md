# Live provider results

Run 2026-12-28T03:33Z by `scripts/live/providers.ts`. Every cell is a real request to the service, except the two marked "local": outages and rate limits were simulated with a local server so the services were not abused. BLOCKED means a missing credential or an access limit, not success.

| provider | index sync | exact name | broad category | niche concept | misspelled query | version lookup | dependency retrieval | alternatives | game filtering | missing credentials | rate limiting (local) | provider downtime (local) | cold / warm cache |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| thunderstore | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | PASS |
| modrinth | n/a | PASS | PASS | PASS | FAIL | PASS | PASS | PASS | PASS | n/a | PASS | PASS | PASS |
| curseforge | n/a | BLOCKED | BLOCKED | BLOCKED | BLOCKED | PASS | n/a | BLOCKED | BLOCKED | PASS | PASS | PASS | BLOCKED |
| nexus | n/a | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | PASS | PASS | PASS | PASS |
| steam | n/a | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | PASS | PASS | PASS | PASS |
| modio | n/a | BLOCKED | BLOCKED | BLOCKED | BLOCKED | FAIL | FAIL | FAIL | BLOCKED | PASS | PASS | PASS | BLOCKED |
| moddb | PASS | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | n/a | PASS | PASS | PASS |
| github | n/a | PASS | PASS | PASS | PASS | BLOCKED | n/a | BLOCKED | PASS | n/a | PASS | PASS | PASS |
| gitlab | n/a | PASS | PASS | PASS | FAIL | FAIL | n/a | FAIL | PASS | PASS | PASS | PASS | PASS |
| modworkshop | n/a | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | n/a | PASS | PASS | PASS |
| gamebanana | n/a | PASS | PASS | PASS | PASS | PASS | n/a | PASS | PASS | n/a | PASS | PASS | PASS |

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

- exact name: **PASS** (350 ms). Sodium
- broad category: **PASS** (56 ms). 20 results, e.g. 3D Placeable Food
- niche concept: **PASS** (541 ms). Ice Age Survival; The Buran; Seasons
- misspelled query: **FAIL** (68 ms). error: got: nothing
- version lookup: **PASS** (84 ms). 125 for Ae6qoBj3, newest 2.4.0+1.21.1
- dependency retrieval: **PASS** (1 ms). 7: P7dR8mSH, 9TbXlAut, TYRF9nUy
- alternatives: **PASS** (159 ms). Scorchful; Ice Age Survival
- game filtering: **PASS** (129 ms). all 125 are Minecraft
- missing credentials: **n/a** (0 ms). no credential exists for this provider
- rate limiting (local): **PASS** (529 ms). search survived; reported: the site asked for fewer requests; waiting 240s before asking again
- provider downtime (local): **PASS** (562 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (26 ms). 14 ms first, 12 ms repeated

## curseforge

- exact name: **BLOCKED** (17 ms). auth: CurseForge needs a free API key (console.curseforge.com)
- broad category: **BLOCKED** (0 ms). auth: CurseForge needs a free API key (console.curseforge.com)
- niche concept: **BLOCKED** (22 ms). needs a key
- misspelled query: **BLOCKED** (1 ms). needs a key
- version lookup: **PASS** (1285 ms). 4230 for 238222, newest 32.5.0.18 for NeoForge 26.4.1
- dependency retrieval: **n/a** (25 ms). 238222 declares none; the field was read without error
- alternatives: **BLOCKED** (15 ms). needs a key
- game filtering: **BLOCKED** (1 ms). needs a key
- missing credentials: **PASS** (0 ms). clear message: CurseForge needs a free API key (console.curseforge.com)
- rate limiting (local): **PASS** (43 ms). search survived; reported: needs a credential (curseforge)
- provider downtime (local): **PASS** (44 ms). search survived; reported: needs a credential (curseforge)
- cold / warm cache: **BLOCKED** (1 ms). needs a key

## nexus

- exact name: **PASS** (1076 ms). Naomi's farm
- broad category: **PASS** (789 ms). 25 results, e.g. Naomi's farm
- niche concept: **PASS** (1283 ms). Seasons FIX; SteadyFlames; VikingSeasons
- misspelled query: **PASS** (177 ms). "Seasns" -> Seasons
- version lookup: **PASS** (479 ms). 1 for valheim/2244, newest 0.212.7
- dependency retrieval: **n/a** (0 ms). valheim/2244 declares none; the field was read without error
- alternatives: **PASS** (2168 ms). Norse Sense - Building Base and Farming QoL; Living World
- game filtering: **PASS** (816 ms). all 117 are Valheim
- missing credentials: **PASS** (743 ms). works without one
- rate limiting (local): **PASS** (378 ms). search survived; reported: the site asked for fewer requests; waiting 240s before asking again
- provider downtime (local): **PASS** (555 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (37 ms). 19 ms first, 18 ms repeated

## steam

- exact name: **PASS** (1421 ms). Brita's Weapon Pack
- broad category: **PASS** (1262 ms). 20 results, e.g. Cold Winters
- niche concept: **PASS** (2078 ms). Project Frostbite - v0.8.5 Alpha; Invernal; Extreme Seasons, Frostbite & Hyperthermia RU/EN
- misspelled query: **PASS** (815 ms). "Britas Wepon Pack" -> Brita's Weapon Pack
- version lookup: **PASS** (432 ms). 1 for 2460154811, newest 2023-03-13 (Workshop has one current version)
- dependency retrieval: **n/a** (0 ms). 2460154811 declares none; the field was read without error
- alternatives: **PASS** (1933 ms). [B42 MP] Sweat & Temperature Control (Fitness & Strength); Project Frostbite - v0.8.5 Alpha
- game filtering: **PASS** (2537 ms). all 138 are Project Zomboid
- missing credentials: **PASS** (495 ms). works without one
- rate limiting (local): **PASS** (464 ms). search survived; reported: the site asked for fewer requests; waiting 240s before asking again
- provider downtime (local): **PASS** (539 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (214 ms). 109 ms first, 105 ms repeated

## modio

- exact name: **BLOCKED** (16 ms). auth: mod.io needs an API key or read token (mod.io/me/access)
- broad category: **BLOCKED** (0 ms). auth: mod.io needs an API key or read token (mod.io/me/access)
- niche concept: **BLOCKED** (4 ms). needs a key
- misspelled query: **BLOCKED** (0 ms). needs a key
- version lookup: **FAIL** (0 ms). error: no mod to look up
- dependency retrieval: **FAIL** (0 ms). error: no mod to look up
- alternatives: **FAIL** (0 ms). error: no mod
- game filtering: **BLOCKED** (1 ms). needs a key
- missing credentials: **PASS** (0 ms). clear message: mod.io needs an API key or read token (mod.io/me/access)
- rate limiting (local): **PASS** (30 ms). search survived; reported: needs a credential (modio)
- provider downtime (local): **PASS** (30 ms). search survived; reported: needs a credential (modio)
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

- exact name: **PASS** (909 ms). ValheimPlus
- broad category: **PASS** (977 ms). 20 results, e.g. MassFarming
- niche concept: **PASS** (1510 ms). Seasons; valheim
- misspelled query: **PASS** (258 ms). "ValheimPlsu" -> ValheimPlus
- version lookup: **BLOCKED** (127 ms). auth: HTTP 403: {"message":"GitHub access to this repository is not enabled for this session. If this is the new name of a repository that this session has,
- dependency retrieval: **n/a** (0 ms). the platform has no dependency data
- alternatives: **BLOCKED** (269 ms). auth: HTTP 403: {"message":"GitHub access to this repository is not enabled for this session. If this is the new name of a repository that this session has,
- game filtering: **PASS** (1566 ms). all 8 are Valheim
- missing credentials: **n/a** (0 ms). a credential is present in this environment
- rate limiting (local): **PASS** (512 ms). search survived; reported: the site asked for fewer requests; waiting 60s before asking again
- provider downtime (local): **PASS** (1158 ms). search survived; reported: HTTP 500
- cold / warm cache: **PASS** (22 ms). 11 ms first, 11 ms repeated

## gitlab

- exact name: **PASS** (1175 ms). Cobblemon
- broad category: **PASS** (939 ms). 18 results, e.g. Cobblemon
- niche concept: **PASS** (351 ms). ToughAsNails
- misspelled query: **FAIL** (314 ms). error: got: nothing
- version lookup: **FAIL** (370 ms). error: no versions
- dependency retrieval: **n/a** (0 ms). the platform has no dependency data
- alternatives: **FAIL** (4019 ms). error: none
- game filtering: **PASS** (1251 ms). all 23 are Minecraft
- missing credentials: **PASS** (0 ms). works without one
- rate limiting (local): **PASS** (1141 ms). search survived; reported: HTTP 429: rate limited
- provider downtime (local): **PASS** (1207 ms). search survived; reported: HTTP 500
- cold / warm cache: **PASS** (8 ms). 4 ms first, 4 ms repeated

## modworkshop

- exact name: **PASS** (1091 ms). [superBLT] Saints Row: The Third - The Belgian Problem
- broad category: **PASS** (809 ms). 20 results, e.g. Weapon Rebalancing
- niche concept: **PASS** (2174 ms). MGS stealth music replacement; Countefeit Stealth 2026; GazAdventures Detection Sound
- misspelled query: **PASS** (1160 ms). "SuperBTL" -> SuperBLT for Linux
- version lookup: **PASS** (360 ms). 1 for 21609, newest waffle
- dependency retrieval: **n/a** (0 ms). 21609 declares none; the field was read without error
- alternatives: **PASS** (1713 ms). Weird Songs Pack (Heist Music); NIKKE Maria-N Heist & Menu Songs
- game filtering: **PASS** (1947 ms). all 96 are PAYDAY 2
- missing credentials: **n/a** (0 ms). no credential exists for this provider
- rate limiting (local): **PASS** (531 ms). search survived; reported: the site asked for fewer requests; waiting 240s before asking again
- provider downtime (local): **PASS** (525 ms). search survived; reported: paused after repeated failures; retrying in 30s
- cold / warm cache: **PASS** (54 ms). 27 ms first, 27 ms repeated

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
