# Provider upgrade: baseline parity and boundaries

Baseline: `891eecdb76b7138dc2acb29db149f92f085072e4` (both origin/main and origin/claude/peaceful-clarke-5zctzf). This matrix records pre-implementation findings from source and official documentation; implementation outcomes and tests are recorded separately.

| Reference / source | Baseline ModAtlas | Gap and scoped direction |
| --- | --- | --- |
| UberMorgott/curseforge-mcp-server @2490402 | Keyed search, first files page, narrow sorts | Games/categories, filters/sorts, bounded paging, metadata, batch/fingerprint reads, per-file changelog. Account changes, publishing, browser/private access excluded. |
| realBritakee/modhelper-mcp @515ddd9 | Basic game/version/loader | Expand game and file reads; no anonymous catalogue. |
| KeiNodens/prismlauncher-mcp @603f5ef | No fingerprint lookup or batches | Explicit project/file/fingerprint lookup, exact versus partial match, download restrictions; no launcher mutation. |
| shrimpwagon/multimc-mcp @ff3bfa7 | Partial platform/version checks | File-specific version/loader evidence and batch metadata; no launcher mutation. |
| vfyjxf/HMCL-MCP @e19920c | Minecraft hardcoded mod class | Categories/classes, modpacks/resource packs/shaders, no fabricated file links. |
| ReviversMC/the-mod-index @32bd224 | No verified cross-provider public identity feed | Public index currently empty; avoid inventing or importing a catalogue. AGPL source reviewed only. |
| CFWidget public API | Numeric lookup/versions only | Canonical project paths/URL, author lookups, user-supplied identifiers; no global search, local metadata scrape or cache. Observed endpoint returns 403 on test PC; no bypass. |
| packwiz/packwiz @170b22d | No explicit fingerprint distinction | Exact vs partial fingerprint and legitimate download availability. |
| 171county/modwrench @8d607ef | mod.io basic search/detail/versions, partial coverage | All 17 mod.io registration capabilities assessed: list_games, get_game, list_mods, search_mods, get_mod, mod_files, popular, get_file, modfile_detail, game_tags, mod_dependencies, top_games, mod_comments, mod_stats, mod_metadata_kvp, mod_tags, mod_events; merge duplicate endpoint views; add bounded filters/pagination, platform/media/related/collection reads where documented. |
| modio/modio-sdk @0b5aa1c, modio/modio-unity @afba048 | Heuristic key vs token, no explicit expiry/auth workflow | Official key and bearer validation, documented email flow only with developer game key and consent; no anonymous API or private auth. |
| lbr88-labs/melvor-game-source-tools @791dde5 | No owned-source local discovery fallback | Source search is game-specific, no universal anonymous source; use only lawfully obtained public metadata and explicit provenance. |
| Yernemm/Bonelab-Modio-Downloader @5c75f47 | Partial PC/Quest labels | Official file/platform metadata; no unauthorized extraction/downloader code. |
| Shared search/solver | Weighted relevance, FTS, basic dedupe and recursive dependencies | Improve narrow concepts, strict identity, pinned versions, cycles and unknowns, evidence-aware ranking. |
| HTTP/cache | Per-host pacing, retry, SQLite, dedup | Credential scope/security, bounded cancellation/retries, response size, status/freshness; protect other providers. |

References: https://docs.curseforge.com/rest-api/ ; https://cfwidget.com/ ; https://docs.mod.io/restapi/ ; https://support.curseforge.com/support/solutions/articles/9000207405-curseforge-3rd-party-api-terms-and-conditions . CurseForge terms prohibit saving/caching data obtained through API/SDK unless separate permissions cover it. Do not persist CF or CFWidget metadata or use old cached rows as keyless results. No undocumented authentication, proxy bypass, account/publishing operations, or redistribution restriction bypass. User-supplied identifiers can be kept as bookmarks. mod.io authenticated discovery requires authorized key/token; partial keyless must be transparent and use only proven public lawful sources. Read reference sources, implement independently; no third-party code copied, no additional server or package required. Worker reports include precise license/source details and omitted functions.

Architecture: six isolated worktrees at shared baseline, with nonoverlapping file ownership; retain public tool names/IDs and optional fields. Bounded advanced read operations inside manage_providers; no credentials accepted by MCP. Test only isolated MODATLAS_HOME and synthetic credentials; no changes to user's active MCP/credentials/settings. Publish PR only after verified build, no main merge or release.
