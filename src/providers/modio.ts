import type { ModRecord, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getCredential } from "../credentials.ts";
import type { GameDef } from "../games.ts";
import { GAMES } from "../games.ts";
import { store } from "../db.ts";
import { getJson, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { isoFromUnix, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

const API = "https://api.mod.io/v1";
interface MFile { id: number; version: string | null; filename: string; filesize: number; date_added: number; changelog: string | null; filehash?: { md5: string }; download?: { binary_url: string }; platforms?: { platform: string; status: number }[] }
interface MMod { id: number; game_id: number; name: string; name_id: string; summary: string; description_plaintext: string | null; profile_url: string; homepage_url: string | null; date_added: number; date_updated: number; date_live: number; maturity_option: number; submitted_by: { username: string }; tags: { name: string }[]; stats: { downloads_total: number; ratings_positive: number; ratings_negative: number; ratings_weighted_aggregate: number; subscribers_total: number }; modfile?: MFile; platforms?: { platform: string }[]; dependencies?: boolean }

function call<T>(path: string, params: Record<string, string | number | null | undefined>, ttl: number, ctx: Ctx): Promise<T> {
  const key = getCredential("modio");
  if (!key) return Promise.reject(new ProviderError("auth", "mod.io needs an API key or read token (mod.io/me/access)"));
  // Short hex strings are API keys and go in the query; anything longer is an OAuth token.
  const isKey = /^[0-9a-f]{32}$/i.test(key);
  return getJson<T>(`${API}${path}?${qs({ ...params, ...(isKey ? { api_key: key } : {}) })}`, { ...(isKey ? {} : { headers: { authorization: `Bearer ${key}` } }), vary: "key", ttl: isKey ? 0 : ttl, ...ctx });
}
async function gameId(game: GameDef, ctx: Ctx): Promise<string> {
  const k = `modio-game:${game.key}`;
  const c = store().kv<string>(k);
  if (c) return c;
  const r = await call<{ data: { id: number }[] }>("/games", { name_id: game.ids.modio }, 7 * 864e5, ctx);
  if (!r.data[0]) throw new ProviderError("not_found", `mod.io does not list ${game.name}`);
  store().setKv(k, String(r.data[0].id));
  store().setKv(`modio-key:${r.data[0].id}`, game.key);
  return String(r.data[0].id);
}
function toRecord(m: MMod): ModRecord {
  const s = m.stats;
  const votes = s.ratings_positive + s.ratings_negative;
  const body = plain(m.description_plaintext ?? "", 40_000);
  return record({
    provider: "modio", id: `${m.game_id}/${m.id}`, game: store().kv<string>(`modio-key:${m.game_id}`) ?? GAMES.find((g) => m.profile_url.includes(`/g/${g.ids.modio}/`))?.key ?? null, name: m.name, author: m.submitted_by.username, summary: m.summary, body: body || null,
    url: m.profile_url, sourceUrl: repoLink(m.homepage_url) ?? repoLink(m.description_plaintext), tags: m.tags.map((t) => t.name), downloads: s.downloads_total, likes: s.ratings_positive, rating: votes >= 5 ? s.ratings_positive / votes : null,
    createdAt: isoFromUnix(m.date_live || m.date_added), updatedAt: isoFromUnix(m.modfile?.date_added ?? m.date_updated), latestVersion: m.modfile?.version ?? null, nsfw: (m.maturity_option & 8) !== 0, size: m.modfile?.filesize ?? null,
    deprecated: saysDiscontinued(`${m.name} ${m.summary}`), extra: { platforms: (m.platforms ?? []).map((p) => p.platform) },
  });
}
const split = (id: string): [string, string] => {
  const m = /^(\d+)\/(\d+)$/.exec(id);
  if (!m) throw new ProviderError("not_found", `"${id}" is not a mod.io id; expected game/mod`);
  return [m[1]!, m[2]!];
};
export const modio: Provider = {
  id: "modio", label: "mod.io", auth: "required", credential: "modio",
  coverage: "Every read needs a free key or token; nothing is available anonymously. Platform tags (PCVR vs Quest) are reported when authors set them.",
  async search(q, game, ctx) {
    const gid = await gameId(game, ctx);
    const r = await call<{ data: MMod[] }>(`/games/${gid}/mods`, { _q: q.text, _limit: Math.min(q.limit, 100), _offset: ((q.page ?? 1) - 1) * q.limit, ...(q.sort === "updated" ? { _sort: "-date_updated" } : q.sort === "downloads" ? { _sort: "-downloads" } : {}) }, 1800_000, ctx);
    return r.data.map(toRecord);
  },
  async get(id, ctx) {
    const [g, m] = split(id);
    return toRecord(await call<MMod>(`/games/${g}/mods/${m}`, {}, 3600_000, ctx));
  },
  async versions(id, ctx) {
    const [g, m] = split(id);
    const files = await call<{ data: MFile[] }>(`/games/${g}/mods/${m}/files`, { _limit: 50, _sort: "-date_added" }, 3600_000, ctx);
    const deps = await call<{ data: { mod_id: number; name: string }[] }>(`/games/${g}/mods/${m}/dependencies`, {}, 3600_000, ctx);
    return files.data.map((f): VersionRecord => ({
      id: String(f.id), version: f.version ?? String(f.id), publishedAt: isoFromUnix(f.date_added), channel: "release", gameVersions: [], loaders: (f.platforms ?? []).map((p) => p.platform), downloads: null, changelog: f.changelog ? plain(f.changelog, 4000) : null,
      dependencies: deps.data.map((d) => ({ uid: `modio:${g}/${d.mod_id}`, name: d.name, kind: "required", range: null })), files: [{ filename: f.filename, url: null, size: f.filesize, hashes: f.filehash ? { md5: f.filehash.md5 } : {}, primary: true }],
    }));
  },
  async changelog(id, ctx) {
    return (await this.versions(id, ctx)).filter((v) => v.changelog).slice(0, 10).map((v) => `## ${v.version}\n${v.changelog}`).join("\n\n") || null;
  },
};
