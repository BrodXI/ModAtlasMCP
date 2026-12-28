import type { ModRecord } from "../types.ts";
import { GAMES } from "../games.ts";
import { getJson, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { iso, record, repoLink, saysDiscontinued, type Provider } from "./base.ts";

const API = "https://api.modworkshop.net";
interface W { id: number; game_id: number; name: string; desc: string; short_desc: string; changelog: string; license: string; repo_url: string | null; downloads: number; likes: number; bumped_at: string; published_at: string; version?: string; suspended: boolean; visibility: string; user?: { name: string }; tags?: { name: string }[]; category?: { name: string } | null; dependencies?: { mod_id: number | null; name: string | null; url: string | null; optional: boolean; mod?: { name: string } }[] }
const toRecord = (m: W, body: boolean): ModRecord =>
  record({
    provider: "modworkshop", id: String(m.id), game: GAMES.find((g) => g.ids.modworkshop === String(m.game_id))?.key ?? null, name: m.name, author: m.user?.name ?? null, summary: m.short_desc || m.desc, body: body ? plain(m.desc, 40_000) || null : null, url: `https://modworkshop.net/mod/${m.id}`,
    sourceUrl: repoLink(m.repo_url) ?? repoLink(m.desc), tags: [m.category?.name, ...(m.tags ?? []).map((t) => t.name)].filter((x): x is string => !!x), downloads: m.downloads, likes: m.likes, createdAt: iso(m.published_at), updatedAt: iso(m.bumped_at), latestVersion: m.version || null,
    license: m.license ? plain(m.license, 120) : null, deprecated: m.suspended || saysDiscontinued(`${m.name} ${m.short_desc}`),
  });
export const modworkshop: Provider = {
  id: "modworkshop", label: "ModWorkshop", auth: "none", credential: null,
  coverage: "Public REST API. Mostly PAYDAY and other Diesel/Unreal heist games; most other titles are empty there.",
  async search(q, game, ctx) {
    const r = await getJson<{ data: W[] }>(`${API}/games/${game.ids.modworkshop}/mods?${qs({ query: q.text, limit: Math.min(q.limit, 50), page: q.page ?? 1, sort: q.sort === "updated" ? "bumped_at" : q.sort === "downloads" ? "downloads" : "best_match" })}`, { ttl: 1800_000, ...ctx });
    return r.data.map((m) => ({ ...toRecord(m, true), game: game.key }));
  },
  get: async (id, ctx) => toRecord(await getJson<W>(`${API}/mods/${encodeURIComponent(id)}`, { ttl: 6 * 3600_000, ...ctx }), true),
  async versions(id, ctx) {
    const m = await getJson<W>(`${API}/mods/${encodeURIComponent(id)}`, { ttl: 6 * 3600_000, ...ctx });
    const f = await getJson<{ data: { id: number; name: string; file: string; size: number; version: string; created_at: string; downloads?: number }[] }>(`${API}/mods/${encodeURIComponent(id)}/files`, { ttl: 3600_000, ...ctx });
    const deps = (m.dependencies ?? []).map((d) => ({ uid: d.mod_id ? `modworkshop:${d.mod_id}` : null, name: d.mod?.name ?? d.name ?? String(d.mod_id), kind: d.optional ? ("optional" as const) : ("required" as const), range: null, ...(d.url ? { note: d.url } : {}) }));
    return f.data.map((x) => ({ id: String(x.id), version: x.version || m.version || String(x.id), publishedAt: iso(x.created_at), channel: "release" as const, gameVersions: [], loaders: [], dependencies: deps, downloads: x.downloads ?? null, changelog: null, files: [{ filename: x.name || x.file, url: `${API}/files/${x.id}/download`, size: x.size, hashes: {}, primary: true }] }));
  },
  changelog: async (id, ctx) => plain((await getJson<W>(`${API}/mods/${encodeURIComponent(id)}`, { ttl: 6 * 3600_000, ...ctx })).changelog, 10_000) || null,
};
