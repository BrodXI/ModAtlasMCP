import type { ModRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { GAMES, type GameDef } from "../games.ts";
import { getJson, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { isoFromUnix, onlyArgs, record, repoLink, saysDiscontinued, type Ctx, type Provider, type ReadArgs } from "./base.ts";

const API = "https://gamebanana.com/apiv11";
interface Rec { _idRow: number; _sModelName: string; _sName: string; _sProfileUrl: string; _tsDateAdded: number; _tsDateModified: number; _tsDateUpdated?: number; _aTags?: (string | { _sTitle?: string; _sValue: string })[]; _aSubmitter?: { _sName: string }; _aGame?: { _idRow: number; _sName: string }; _aRootCategory?: { _sName: string }; _aSubCategory?: { _sName: string }; _aCategory?: { _sName: string }; _sVersion?: string; _bIsObsolete?: boolean; _nLikeCount?: number; _nViewCount?: number; _nDownloadCount?: number; _sText?: string; _sDescription?: string; _sLicense?: string; _bHasContentRatings?: boolean; _aContentRatings?: object; _aFiles?: { _idRow: number; _sFile: string; _nFilesize: number; _tsDateAdded: number; _nDownloadCount: number; _sDownloadUrl: string; _sMd5Checksum: string; _sVersion?: string }[]; _aRequirements?: [string, string?][] }
const tag = (t: NonNullable<Rec["_aTags"]>[number]): string => (typeof t === "string" ? t : [t._sTitle, t._sValue].filter(Boolean).join(": "));
function toRecord(r: Rec, game: GameDef | null): ModRecord {
  const text = r._sText ? plain(r._sText, 40_000) : null;
  return record({
    provider: "gamebanana", id: String(r._idRow), game: game?.key ?? GAMES.find((g) => g.ids.gamebanana === String(r._aGame?._idRow))?.key ?? null, name: r._sName, author: r._aSubmitter?._sName ?? null,
    summary: r._sDescription || text?.slice(0, 400) || [r._aRootCategory?._sName, r._aSubCategory?._sName].filter(Boolean).join(" / "), body: text, url: r._sProfileUrl, sourceUrl: repoLink(r._sText),
    tags: [r._aRootCategory?._sName, r._aSubCategory?._sName, r._aCategory?._sName, ...(r._aTags ?? []).map(tag)].filter((x): x is string => !!x), downloads: r._nDownloadCount ?? null, likes: r._nLikeCount ?? null,
    createdAt: isoFromUnix(r._tsDateAdded), updatedAt: isoFromUnix(r._tsDateUpdated ?? r._tsDateAdded), latestVersion: r._sVersion || null, nsfw: !!r._bHasContentRatings || !!r._aContentRatings, license: r._sLicense ? plain(r._sLicense, 200) : null,
    deprecated: !!r._bIsObsolete || saysDiscontinued(r._sName), extra: { views: r._nViewCount, gameName: r._aGame?._sName },
  });
}
const SORTS: Record<string, string> = { newest: "Generic_Newest", updated: "Generic_LatestModified", downloads: "Generic_MostDownloaded", likes: "Generic_MostLiked", views: "Generic_MostViewed" };
function gameRow(name: string | undefined): string {
  const g = name ? GAMES.find((x) => x.ids.gamebanana && [x.key, x.name, ...x.aliases].some((n) => n.toLowerCase() === name.toLowerCase())) : undefined;
  if (g) return g.ids.gamebanana!;
  if (name && /^\d+$/.test(name)) return name;
  throw new ProviderError("unsupported", "pass game as a known game name or a GameBanana game id (see the games operation)");
}
interface Cat { _idRow: number; _sName: string; _nItemCount: number; _nCategoryCount: number }
const categories = (game: string, ctx: Ctx): Promise<Cat[]> => getJson<Cat[]>(`${API}/Mod/Categories?${qs({ _idGameRow: game, _sSort: "a_to_z", _bShowEmpty: "false" })}`, { ttl: 864e5, ...ctx });
async function categoryId(game: string, name: string, ctx: Ctx): Promise<number> {
  if (/^\d+$/.test(name)) return Number(name);
  const hit = (await categories(game, ctx)).find((c) => c._sName.toLowerCase() === name.toLowerCase());
  if (!hit) throw new ProviderError("unsupported", `GameBanana has no top-level category "${name}" for this game; see the categories operation`);
  return hit._idRow;
}
/** The listing endpoint, which alone can filter by category and sort by a chosen measure. */
async function index(o: { game: string; category?: number; name?: string; sort?: string; page: number; limit: number }, ctx: Ctx): Promise<{ total: number; records: Rec[] }> {
  const p = new URLSearchParams({ _nPage: String(o.page), _nPerpage: String(Math.min(o.limit, 50)) });
  p.set(o.category ? "_aFilters[Generic_Category]" : "_aFilters[Generic_Game]", o.category ? String(o.category) : o.game);
  if (o.name) p.set("_aFilters[Generic_Name]", `contains,${o.name}`);
  if (o.sort) p.set("_sSort", o.sort);
  const r = await getJson<{ _aMetadata?: { _nRecordCount: number }; _aRecords?: Rec[] }>(`${API}/Mod/Index?${p}`, { ttl: 1800_000, ...ctx });
  return { total: r._aMetadata?._nRecordCount ?? 0, records: r._aRecords ?? [] };
}
const sortKey = (name: string | undefined): string | undefined => {
  if (name && !SORTS[name]) throw new ProviderError("unsupported", `GameBanana sorts by ${Object.keys(SORTS).join(", ")}`);
  return name ? SORTS[name] : undefined;
};
async function inspect(op: string, a: ReadArgs, ctx: Ctx): Promise<unknown> {
  const limit = Math.min(a.limit ?? 20, 50), page = a.page ?? 1;
  if (op === "games") {
    onlyArgs(a, "query");
    const r = await getJson<{ _aRecords?: { _idRow: number; _sName: string }[] }>(`${API}/Util/Game/NameMatch?${qs({ _sName: a.query })}`, { ttl: 864e5, ...ctx });
    return { items: (r._aRecords ?? []).map((g) => ({ id: String(g._idRow), name: g._sName })) };
  }
  if (op === "categories") { onlyArgs(a, "game"); return { items: (await categories(gameRow(a.game), ctx)).map((c) => ({ id: c._idRow, name: c._sName, mods: c._nItemCount, subcategories: c._nCategoryCount })) }; }
  if (op === "browse") {
    onlyArgs(a, "game", "query", "category", "providerSort", "page", "limit");
    const game = gameRow(a.game);
    const sort = sortKey(a.providerSort);
    const r = await index({ game, page, limit, ...(a.category ? { category: await categoryId(game, String(a.category), ctx) } : {}), ...(a.query ? { name: a.query } : {}), ...(sort ? { sort } : {}) }, ctx);
    return { total: r.total, page, items: r.records.map((x) => ({ uid: `gamebanana:${x._idRow}`, name: x._sName, author: x._aSubmitter?._sName, category: x._aRootCategory?._sName, likes: x._nLikeCount, updated: isoFromUnix(x._tsDateModified)?.slice(0, 10), url: x._sProfileUrl })) };
  }
  if (op === "files") {
    onlyArgs(a, "locator", "limit");
    const id = /(?:^|\/mods\/|gamebanana:)(\d+)\/?$/.exec(a.locator ?? "")?.[1];
    if (!id) throw new ProviderError("unsupported", "pass the mod id or link as locator");
    const r = await getJson<{ _aFiles?: GbFile[]; _aArchivedFiles?: GbFile[] }>(`${API}/Mod/${id}/DownloadPage`, { ttl: 3600_000, ...ctx });
    const show = (f: GbFile, archived: boolean) => ({ id: f._idRow, file: f._sFile, size: f._nFilesize, added: isoFromUnix(f._tsDateAdded)?.slice(0, 10), downloads: f._nDownloadCount, md5: f._sMd5Checksum, description: f._sDescription ? plain(f._sDescription, 160) : undefined, scan: f._sAnalysisResult, archived, url: f._sDownloadUrl });
    const all = [...(r._aFiles ?? []).map((f) => show(f, false)), ...(r._aArchivedFiles ?? []).map((f) => show(f, true))];
    return { total: all.length, items: all.slice(0, limit) };
  }
  throw new ProviderError("unsupported", `unknown operation ${op}`);
}
interface GbFile { _idRow: number; _sFile: string; _nFilesize: number; _tsDateAdded: number; _nDownloadCount: number; _sDownloadUrl: string; _sMd5Checksum: string; _sDescription?: string; _sAnalysisResult?: string }

export const gamebanana: Provider = {
  id: "gamebanana", label: "GameBanana", auth: "none", credential: null,
  coverage: "Public site API: search, categories, files with checksums, requirements and licences. Search matches titles and tags, so concept searches return less than elsewhere; download counts appear only on a mod's own page.",
  filters: ["category", "providerSort"],
  operations: { games: "find a game id (query)", categories: "a game's mod categories (game)", browse: "list by category and sort (game, category, query, providerSort newest|updated|downloads|likes|views, page)", files: "current and archived files with checksums (locator)" },
  inspect,
  async search(q, game, ctx) {
    const sort = sortKey(q.providerSort);
    if (q.category || sort) {
      const r = await index({ game: game.ids.gamebanana!, page: q.page ?? 1, limit: q.limit, ...(q.category ? { category: await categoryId(game.ids.gamebanana!, q.category, ctx) } : {}), ...(q.text.length >= 3 ? { name: q.text } : {}), ...(sort ? { sort } : {}) }, ctx);
      // A category id belongs to one game; anything from another is dropped rather than relabelled.
      return r.records.filter((x) => !x._aGame || String(x._aGame._idRow) === game.ids.gamebanana).map((x) => toRecord(x, game));
    }
    if (q.text.length < 3) return [];
    const r = await getJson<{ _aRecords?: Rec[] }>(`${API}/Util/Search/Results?${qs({ _sSearchString: q.text, _nPage: q.page ?? 1, _sModelName: "Mod", _idGameRow: game.ids.gamebanana, _sOrder: q.sort === "updated" ? "udate" : q.sort === "downloads" ? "popularity" : "best_match" })}`, { ttl: 3600_000, ...ctx });
    return (r._aRecords ?? []).filter((x) => String(x._aGame?._idRow) === game.ids.gamebanana).slice(0, q.limit).map((x) => toRecord(x, game));
  },
  async get(id, ctx) {
    if (!/^\d+$/.test(id)) throw new ProviderError("not_found", "GameBanana ids are numeric");
    return toRecord(await getJson<Rec>(`${API}/Mod/${id}/ProfilePage`, { ttl: 6 * 3600_000, ...ctx }), null);
  },
  async versions(id, ctx) {
    const r = await getJson<Rec>(`${API}/Mod/${id}/ProfilePage`, { ttl: 6 * 3600_000, ...ctx });
    const deps = (r._aRequirements ?? []).map(([name, url]) => ({ uid: /gamebanana\.com\/mods\/(\d+)/.exec(url ?? "") ? `gamebanana:${/mods\/(\d+)/.exec(url!)![1]}` : null, name: plain(name), kind: "required" as const, range: null, ...(url ? { note: url } : {}) }));
    return (r._aFiles ?? []).map((f) => ({ id: String(f._idRow), version: f._sVersion || r._sVersion || f._sFile, publishedAt: isoFromUnix(f._tsDateAdded), channel: "unknown" as const, gameVersions: [], loaders: [], dependencies: deps, downloads: f._nDownloadCount, changelog: null, files: [{ filename: f._sFile, url: f._sDownloadUrl, size: f._nFilesize, hashes: { md5: f._sMd5Checksum }, primary: true }] }));
  },
  async changelog(id, ctx) {
    const r = await getJson<{ _aRecords?: { _sName: string; _tsDateAdded: number; _sVersion?: string; _sText?: string; _aChangeLog?: { text: string; cat: string }[] }[] }>(`${API}/Mod/${id}/Updates?_nPage=1&_nPerpage=10`, { ttl: 6 * 3600_000, ...ctx });
    return (r._aRecords ?? []).map((u) => `## ${u._sVersion || u._sName} (${isoFromUnix(u._tsDateAdded)?.slice(0, 10)})\n${[plain(u._sText, 1500), ...(u._aChangeLog ?? []).map((c) => `${c.cat}: ${plain(c.text)}`)].filter(Boolean).join("\n")}`).join("\n\n") || null;
  },
};
