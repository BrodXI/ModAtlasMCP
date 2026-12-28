import type { ModRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { GAMES, type GameDef } from "../games.ts";
import { getJson, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { isoFromUnix, record, repoLink, saysDiscontinued, type Provider } from "./base.ts";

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
export const gamebanana: Provider = {
  id: "gamebanana", label: "GameBanana", auth: "none", credential: null,
  coverage: "Public site API: search, files, requirements and licences. Search matches titles and tags, so concept searches return less than elsewhere.",
  async search(q, game, ctx) {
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
