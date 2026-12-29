# Steam Workshop

## Importing a collection
`modpack` with action `import` and `source` set to a collection link or id saves it as a pack. Linked collections are opened, required items are added, and each gap is named under the pack's changes:

- items Steam no longer shows publicly (deleted, private or never existed: Steam gives the same answer for all three)
- items or requirement lists that could not be read this time
- repeated listings, circular links and items made for another game

`check_compatibility`, `build_modpack` `include` and `modpack` `add` also accept collection ids and expand them.
`manage_providers` with action `inspect`, provider `steam` offers `collection`, `item` and `history`.

## Without a Steam Web API key
- Search reads the public browse page. Items and collections come from Valve's keyless `ISteamRemoteStorage` API.
- Requirements are on public item pages only, one request per item. Measured live on 2026-12-29: Steam accepted 20 item pages, refused the rest, and accepted 20 more about ten minutes later. An import waits briefly, then saves the pack with the unread lists named. Importing again continues, because lists already read are kept. A 152-item collection needs about eight such runs. While Steam is refusing, keyless Workshop search and page reads are refused too.
- The keyless API returns "not found" for some items whose page is public. Those are read from the page and marked `pageOnly`; lifetime subscribers and size are then unknown.

## With a key
Search uses `IPublishedFileService/QueryFiles` and item details use `GetDetails`, which returns requirements in batches of 100. These paths follow Valve's documentation and have not been run against the live service: no key was available.

## Limits
- Steam keeps no version history, so a pack always means "the current revision".
- Requirements are what the author listed. Nothing here shows that two items are compatible or conflict.
- `role` (framework, extension, map, weapon, npc, vehicle, gamemode, tool, asset) comes from the author's tags and title and the number of required items. `roleBasis` says which. Items that say neither have none.
- Page readers depend on Steam's page layout and need checking if Steam changes it.

## Measured 2026-12-29 (live, no key)
Baseline is main at 3b3f84d.

| Check | Baseline | Now |
| --- | --- | --- |
| Open collection 3850430107 | error "no such public Workshop item" | 223 items, 4.8 s |
| Open collection 3704649846 | error | 152 items, 4.1 s |
| Author shown, search "ArcCW" and "ARC9" (first 8 rows) | none | all |
| Required items of "[ArcCW] M9K/CSS Extras Pack" | 2 | 2 |
| Required items when a collection is imported | no import | read until Steam refuses (20 pages per window) |

Timings are single runs before the page pace was lowered from 1 to 0.3 a second, so large reads are now slower. Neither of the two test collections is returned by the keyless collection API, so both depend on their public pages and cannot be opened while Steam is refusing page reads. The final bundle smoke test ran during such a refusal: it listed 12 tools and imported "ArcCW Official Collection" (15 items, requirements unread), and both page-only collections returned a rate limit error.

Retest on the combined bundle at 20:13 UTC, once the limit had cleared: both collections (3704649846 and 3850430107) opened through `inspect collection`.
