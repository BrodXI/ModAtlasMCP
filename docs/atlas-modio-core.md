# mod.io read-only integration

The provider follows the [official REST API](https://docs.mod.io/restapiref/) and its [migration notes](https://docs.mod.io/restapiref/changelog/). Use the app-specific host supplied by mod.io and a read credential; the legacy global host is restricted. Catalog size and available platforms depend on the app/game and its access policy. Metadata comes from mod.io; each project carries its canonical profile URL. No authenticated upstream response is written to the HTTP disk cache.

## Capability matrix, from source inspection

Before = repository baseline `891eecd`. Reference = [ModWrench mod.io registrations at 8d607ef](https://github.com/171county/modwrench/blob/8d607ef32250d9e7dd3a85202d4f861cad314704/packages/modio/src/register.ts). Its 17 registered tools implement 16 distinct operations; the two file detail tools target one endpoint. ModAtlas supplies a unified read selector rather than seventeen new tool descriptions.

| ModWrench operation | Before | Implemented mod.io operation / difference |
|---|---|---|
| list_games | Lookup of configured slugs only | `games`: paged open third-party catalog, optional name query |
| get_game | No detail view | `game`: game ID, slug, summary, URL, stats and platforms when reported |
| list_mods | Partial | `mods`: paged public records; exact, contains, name-word, batch ID and date/author/tag filters |
| get_mod | Partial | `mod`: submitter, metadata, author evidence, live platform bindings, media, update and file ID |
| search_mods | Basic search; ignored tags | Shared search and `mods`: tags, exact title promotion, sorting, per-platform request |
| mod_files | Single 50-file page | `files`: cursor through release history with changelog, hashes, approval and expiry metadata |
| popular | Absent | `popular`: ranks by subscriptions; `trending` sort ranks by 24h downloads. Does not claim an undocumented trend score |
| get_file | Absent | `file`: one specific validated release |
| game_tags | Absent | `tags`: public category groups and choices, with a truncation indicator |
| mod_dependencies | First page; wrong ID field | `dependencies`: reads direct, project-level declarations and emits game/project UIDs |
| top_games | Absent | `topGames`: documented server-side mod-count sort, no crawl |
| mod_comments | Absent | `comments`: paged, bounded, inert user text |
| modfile_detail | Absent | Same `file` operation; never returns a signed download URL |
| mod_stats | Partial counts inline | `stats`: downloads, subscribers, votes, weighted rating and rank when supplied |
| mod_metadata_kvp | Absent | `metadata`: projected public key/value fields rather than arbitrary blobs |
| mod_tags | Inline only | `modTags`: paged project tag list |
| mod_events | Absent | `events`: activity type, date and resource ID; compare file IDs/timestamps for updates |

Additional reads: `team` (public names/roles only), `media` (gallery, public video and 3D links), `collections` (game directory or containing a project), and `dependants` (reverse dependencies, a factual relationship rather than a general recommendation). Unsupported or restricted operations surface provider errors. No sign-in UI, publishing, uploads, subscriptions, voting, purchases, downloads or archive extraction in these read tools.

## Query and paging semantics

- Numeric game IDs are verified on the official endpoint. Other game identifiers try a slug then an unambiguous normalized title in a bounded name query. Never choose an arbitrary fuzzy match. A bounded query cannot prove a game absent from the global service.
- Use `gameId`/`modId`/`fileId` as positive integers. The provider's normal project IDs are `modio:gameID/modID`; the detail adapter also accepts a canonical `https://mod.io/g/<game>/m/<slug>` URL.
- `mods` accepts up to 50 IDs, a submitter ID, exact provider tags, `updatedSince` inclusive Unix seconds, and a match mode (`exact`, `contains`, or `words`). On mod.io, `_q` matches name words, **not** an arbitrary project's full description. Popularity never becomes positive evidence for topical relevance or compatibility.
- `platform` sets the official platform header, not a guessed tag or loader. If omitted, mod.io's own default (normally Windows on filtered games) applies. An explicit platform also requires a live project binding (or an approved/live file for historical release inspection). Unverified records are withheld and a partial page explains why. Repeat with the platform of interest; one platform's search is not the complete cross-platform catalog.
- Inspector pages default to 15 records and cap at 50; use explicit `nextOffset`. Provider totals are totals for the grant and query; discarded restricted entries may mean fewer returned records. `complete-page` refers only to that read under the applied filters, not the entire platform.
- The shared versions interface (which has no cursor) fetches at most three 50-item pages per resource. If history exceeds that scan, use `files` directly. Dependency errors/truncation/hidden rows set `unread` rather than reporting a confirmed dependency-free release. Declaration is project-wide: do not interpret a missing range as guaranteed compatibility with every file.
- `downloads_today` is an activity signal. File dates, current platform release IDs and change events show updates; no polling job or stale project inference is started.
- Direct binary links may contain short-lived verification hashes or ownership/access requirements. The MCP reports that a provider link was returned and its expiry when available, omits the link, and points to the canonical project page. A positive presence flag is not an entitlement check.

## Compatibility evidence, including BONELAB

A **live** project platform binding comes from `platforms[].platform` and a positive `modfile_live`. On a release, `status=0/1/2/3` means pending/approved/denied/targeted. Approval is not proof that this is the current live file. Windows, Android and Oculus are distinct literals. A Windows build is not proof of functioning PCVR multiplayer, and generic Android targeting alone is not proof of standalone Quest compatibility. Platform strings are never inserted into loader/version lists.

Fusion, patch, game-content and framework evidence is a short **quoted author claim**, with the source and `verified:false`. Negative statements remain negative. Empty evidence means unknown; “Fusion” in a tag is not a test result. Map, avatar, vehicle, weapon and SDK/code wording can provide classification hints, not independent compatibility certification. Framework requirements are stronger when the project directly declares a matching dependency. The REST API does not certify every patch, loader, headset or user configuration.

## Access, failures, and privacy

Only accepted/public projects and third-party-enabled games are shareable; no hidden/pending/private mod is remembered. No independent keyless live API was found. A keyless search can use previously eligible local public summaries; absence there never proves no matching online project exists. Missing/expired/rejected credentials, downtime and rate limits can recover those records, with an explanatory coverage marker. Cancellation, project rejection, a permission denial on an individual resource and a removed project must never cause an older record to be served as a success. Full version/relationship data still requires authorized access. No speculative API-key extraction, website crawling, unrelated accounts or fabricated platform files. Inspect operations require a credential, even if a partial local summary exists. Provider and community text is untrusted. No additional server or runtime dependency.

## Other sources evaluated; attribution

Clean implementation against public schemas. No reference code, binaries, game source, textures or other protected assets vendored.

| Source inspected | Relevant evidence | Adoption decision |
|---|---|---|
| [ModWrench](https://github.com/171county/modwrench/tree/8d607ef32250d9e7dd3a85202d4f861cad314704/packages/modio), MIT | register.ts and package manifest: catalog, files, community, MCP/UI dependencies | Unified bounded views instead of wrapping a second MCP or UI; actual SDK/REST takes precedence if examples disagree |
| [modio/modio-unity](https://github.com/modio/modio-unity/tree/afba0482a1d00c53dc10dc4c482a14fc9941b62c/Modio/API/Generated), MIT | Generated REST requests and response types, platform moderation states, author/collection/dependency fields | Schema validation reference; no Unity or generated-client dependency |
| [modio/modio-sdk](https://github.com/modio/modio-sdk/blob/0b5aa1cefa1a9751b2e39e5351276d39466a1499/modio/modio/ModioSDK.h), root source MIT; separate bundled components | C++ game runtime, async game/mod/media/dependency APIs; CMake/native footprint | No download/install, native binary, subscriptions or other account mutations |
| [melvor-game-source-tools](https://github.com/lbr88-labs/melvor-game-source-tools/blob/791dde5482a6ed019d15c77a4aa66307f0b9b51d/scripts/mod-manager-sources.mjs), MIT | Game-specific local source management/browser sessions, unreachable-service handling | Distinguish coverage; avoid game-source downloads and account/browser automation |
| [BONELAB downloader](https://github.com/Yernemm/Bonelab-Modio-Downloader/blob/5c75f47baefe70baf77234fdf5712f97dc6aaeb1/download.py), no repository license found | Platform-targeted installation, download/extract and file comparisons; not an MCP | No code copied, extraction, stale list dependency or implied Quest compatibility |
| [modio-rs](https://github.com/nickelc/modio-rs/tree/55283878947123e8e916d7d3b646233da7e895c8), MIT or Apache-2.0 | Maintained typed REST client/filter abstractions, Cargo deps and native networking stack | Additional independent reference, not a Node runtime dependency |

Verification: contract fixtures cover both correct and malformed pagination, routing, wrong IDs, public-only gates, platform approvals, explicit negatives, sort/filter parameters, canceled and unavailable requests. No authenticated production verification or paid/live performance benchmarking claimed. The anonymous legacy API returned HTTP 401 during discovery. See the PR testing evidence for the integrated run.
