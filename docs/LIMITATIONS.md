# Known limitations

## Needs credentials (not verified live)
- Nexus: per-file dependencies and page changelogs need a personal key.
- Steam Web API, CurseForge, mod.io: keyed paths are covered by mocked tests only. BONELAB maps and avatars live mainly on mod.io, so BONELAB discovery is thin without it.
- GitHub: unauthenticated search is rate limited (and answered 401 from the development container).

## Site restrictions, respected
- ModDB forbids every URL with a query string: only front listing pages are indexed. A full name or link is looked up directly.
- GTA5-Mods forbids search and downloads: category listings are indexed. The first search on a fresh install answers from a partial index after about 5 seconds.
- CurseForge terms forbid storing API data, so it cannot go into saved packs.
- GitLab limits anonymous requests per address.

## Data the sites do not provide
- GameBanana list records carry no download counts.
- GTA5-Mods frameworks and Enhanced/Legacy support are read from page prose and marked as such.
- ModWorkshop, ModDB and GTA5-Mods publish no game-version compatibility.
- Thunderstore and Steam details: see [thunderstore.md](thunderstore.md).

## Discovery
- Description search is keyword-bound and can return nothing or loosely related results. When no listing covers every named subject, partial matches are labelled.
- Two sites' pages with the same address name and a word-for-word description of twelve words or more are joined even when titles and credited names differ, unless they declare different repositories. A copy that reused both would be joined too.
- What counts as a weapon is read from categories and wording: add-ons, NPCs, accessories and gadget "guns" (portal, spawn, grappling) are recognised only when the listing uses those words.
- A request ending in "weapons" or "guns" is judged by how a listing is filed and what it says it adds. A weapon mod that does neither and names no weapon is left out.
- Listings are joined across sites by a shared repository only when the repository is named like the mod. A reupload that declares the original's repository and title is joined too, shown as "linked source".
- Replacements for a mod described only by a goal (performance, immersion) must share a word about how it works. This is still a word rule, not proof that one does the other's job.
- Initials a title carries neither as a tag nor spells out are not found by name. A mod the site marks adult (CBBE on Nexus) stays hidden unless adult results are allowed. Initials are found on Nexus when the title carries them ("... - USSEP"), at the cost of one extra request. Translation and add-on titles are recognised by wording, so unusual ones can slip through.
- BONELAB maps are mostly on mod.io. Without a key, requests such as a dark forest map get few, loose results.
- The keyless 152-item Steam collection takes about eight import runs to read every requirement list.
- Description requests score about 40 to 45 out of 100 without caller concepts and 50 to 60 with them on judged top-five relevance ([benchmarks](BENCHMARKS.md)): matching is by words, so "play with more than four friends" finds no lobby-size mod. Dependency correctness and recovery from provider failures have no benchmark.
- Theme coverage and setting contradictions are word rules: only a snow setting excludes desert or jungle titles.
- A requested game version or loader leaves out what a site declares it cannot run on, and names it. Only Modrinth and CurseForge can confirm both in one release (the 20 leading results); Thunderstore, Nexus, GameBanana, ModDB, GitHub, GitLab and ModWorkshop state neither, so their results stay, marked unconfirmed or unknown. A version or loader read from the query wording only affects ranking. CurseForge without a key sees a partial file list, so it can confirm support but not rule it out. GTA V editions are read from titles and never exclude.
- Built packs are a starting point: themes can be thinly served, and compatibility checks read metadata and archives, never run the game.
- Vortex deployment reading assumes a `gameId` field that has not been checked against a real manifest. Nothing was run on Windows in this upgrade.

## Open issues

- "Session terminated" through MCPProxy: MCPProxy (0.79.1 and 0.79.2) ends a client's HTTP session 30 minutes after its last request, and there is no setting for it. A client that does not initialize again on the 404 keeps failing until it reconnects or MCPProxy restarts. Seen with local MCPProxy clients and reproduced with a shortened timeout and the MCP Python SDK. Mod Atlas cannot change it, because the session is between the client and MCPProxy.
- The original "Session terminated" report on a private tunnel route is still unexplained. That route's wrapper opens a new MCPProxy session for every call, so the idle limit does not apply to it.
- In `mod-atlas http`, a restart ends every session; a client has to initialize again when it gets 404.
