# Known limitations

## Needs credentials (not verified live)
- Nexus: per-file dependencies and page changelogs need a personal key.
- Steam Web API, CurseForge, mod.io: keyed paths are covered by mocked tests only. BONELAB maps and avatars live mainly on mod.io, so BONELAB discovery is thin without it.
- GitHub: unauthenticated search is rate limited (and answered 401 from the development container).

## Site restrictions, respected
- ModDB forbids every URL with a query string: only front listing pages are indexed. A full name or link is looked up directly.
- GTA5-Mods forbids search and downloads: category listings are indexed. The first search on a fresh install answers from a partial index after about 8 to 11 seconds.
- CurseForge terms forbid storing API data, so it cannot go into saved packs.
- GitLab limits anonymous requests per address.

## Data the sites do not provide
- GameBanana list records carry no download counts.
- GTA5-Mods frameworks and Enhanced/Legacy support are read from page prose and marked as such.
- ModWorkshop, ModDB and GTA5-Mods publish no game-version compatibility.
- Thunderstore and Steam details: see [thunderstore.md](thunderstore.md).

## Discovery
- Description search is keyword-bound and can return nothing or loosely related results. When no listing covers every named subject, partial matches are labelled.
- Built packs are a starting point: themes can be thinly served, and compatibility checks read metadata and archives, never run the game.
- Vortex deployment reading assumes a `gameId` field that has not been checked against a real manifest. Nothing was run on Windows in this upgrade.
