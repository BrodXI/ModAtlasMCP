import type { ModRecord } from "../types.ts";
import { GAMES } from "../games.ts";
import { getJson, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { ProviderError } from "../types.ts";
import { iso, onlyArgs, record, repoLink, saysDiscontinued, type Ctx, type Provider, type ReadArgs } from "./base.ts";

const API = "https://api.modworkshop.net";
interface W { id: number; game_id: number; name: string; desc: string; short_desc: string; changelog: string; license: string; repo_url: string | null; downloads: number; likes: number; bumped_at: string; published_at: string; version?: string; suspended: boolean; visibility: string; user?: { name: string }; tags?: { name: string }[]; instructs_template?: { dependencies?: Dep[] } | null; category?: { name: string } | null; dependencies?: Dep[] }
interface Dep { mod_id: number | null; name: string | null; url: string | null; optional: boolean; mod?: { name: string } }
interface Named { id: number; name: string }
const toRecord = (m: W, body: boolean): ModRecord =>
  record({
    provider: "modworkshop", id: String(m.id), game: GAMES.find((g) => g.ids.modworkshop === String(m.game_id))?.key ?? null, name: m.name, author: m.user?.name ?? null, summary: m.short_desc || m.desc, body: body ? plain(m.desc, 40_000) || null : null, url: `https://modworkshop.net/mod/${m.id}`,
    sourceUrl: repoLink(m.repo_url) ?? repoLink(m.desc), tags: [m.category?.name, ...(m.tags ?? []).map((t) => t.name)].filter((x): x is string => !!x), downloads: m.downloads, likes: m.likes, createdAt: iso(m.published_at), updatedAt: iso(m.bumped_at), latestVersion: m.version || null,
    license: m.license ? plain(m.license, 120) : null, deprecated: m.suspended || saysDiscontinued(`${m.name} ${m.short_desc}`),
  });
const SORTS: Record<string, string> = { relevance: "best_match", downloads: "downloads", likes: "likes", views: "views", updated: "bumped_at", published: "published_at", score: "score", weekly: "weekly_score" };
/** The API refuses a limit over 50, so long lists are paged. */
async function list(game: string, what: "categories" | "tags", ctx: Ctx): Promise<Named[]> {
  const all: Named[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await getJson<{ data: Named[]; meta?: { last_page?: number } }>(`${API}/games/${game}/${what}?limit=50&page=${page}`, { ttl: 7 * 864e5, ...ctx });
    all.push(...r.data);
    if (page >= (r.meta?.last_page ?? 1)) break;
  }
  return all;
}
async function ids(game: string, what: "categories" | "tags", names: readonly string[], ctx: Ctx): Promise<number[]> {
  const all = await list(game, what, ctx);
  return names.map((n) => {
    const hit = all.find((x) => x.name.toLowerCase() === n.toLowerCase() || String(x.id) === n);
    if (!hit) throw new ProviderError("unsupported", `ModWorkshop has no ${what === "tags" ? "tag" : "category"} "${n}" for this game`);
    return hit.id;
  });
}
/** A mod's own requirements plus those of its installation template, which is where frameworks such as BLT usually sit. */
function requirements(m: W) {
  const seen = new Set<string>();
  return [...(m.dependencies ?? []), ...(m.instructs_template?.dependencies ?? [])].flatMap((d) => {
    const uid = d.mod_id ? `modworkshop:${d.mod_id}` : null, name = d.mod?.name ?? d.name ?? d.url ?? "unnamed requirement";
    if (d.mod_id === m.id || seen.has(uid ?? name)) return [];
    seen.add(uid ?? name);
    return [{ uid, name, kind: d.optional ? ("optional" as const) : ("required" as const), range: null, ...(d.url ? { note: d.url } : {}) }];
  });
}
async function inspect(op: string, a: ReadArgs, ctx: Ctx): Promise<unknown> {
  const game = GAMES.find((g) => g.ids.modworkshop && [g.key, g.name, ...g.aliases].some((n) => n.toLowerCase() === (a.game ?? "payday 2").toLowerCase()))?.ids.modworkshop;
  if (!game) throw new ProviderError("unsupported", "name a game ModWorkshop carries in this server's list, such as payday 2");
  if (op === "categories" || op === "tags") { onlyArgs(a, "game"); return { items: (await list(game, op, ctx)).map((x) => x.name) }; }
  throw new ProviderError("unsupported", `unknown operation ${op}`);
}

export const modworkshop: Provider = {
  id: "modworkshop", label: "ModWorkshop", auth: "none", credential: null,
  coverage: "Public REST API with files, requirements, categories and tags. Mostly PAYDAY and other heist games; most other titles are empty there.",
  filters: ["category", "tags", "providerSort"],
  operations: { categories: "category names usable as a search filter (game)", tags: "tag names usable as a search filter (game)" },
  inspect,
  async search(q, game, ctx) {
    const sort = q.providerSort ? SORTS[q.providerSort] : q.sort === "updated" ? "bumped_at" : q.sort === "downloads" ? "downloads" : "best_match";
    if (!sort) throw new ProviderError("unsupported", `ModWorkshop sorts by ${Object.keys(SORTS).join(", ")}`);
    const filter = new URLSearchParams();
    if (q.category) filter.set("category_id", String((await ids(game.ids.modworkshop!, "categories", [q.category], ctx))[0]));
    if (q.tags?.length) for (const id of await ids(game.ids.modworkshop!, "tags", q.tags, ctx)) filter.append("tags[]", String(id));
    const more = filter.toString();
    const r = await getJson<{ data: W[] }>(`${API}/games/${game.ids.modworkshop}/mods?${qs({ query: q.text, limit: Math.min(q.limit, 50), page: q.page ?? 1, sort })}${more ? `&${more}` : ""}`, { ttl: 1800_000, ...ctx });
    return r.data.map((m) => ({ ...toRecord(m, true), game: game.key }));
  },
  get: async (id, ctx) => toRecord(await getJson<W>(`${API}/mods/${encodeURIComponent(id)}`, { ttl: 6 * 3600_000, ...ctx }), true),
  async versions(id, ctx) {
    const m = await getJson<W>(`${API}/mods/${encodeURIComponent(id)}`, { ttl: 6 * 3600_000, ...ctx });
    const f = await getJson<{ data: { id: number; name: string; file: string; size: number; version: string; created_at: string; downloads?: number; version_type?: string }[] }>(`${API}/mods/${encodeURIComponent(id)}/files`, { ttl: 3600_000, ...ctx });
    const deps = requirements(m);
    return f.data.map((x) => ({ id: String(x.id), version: x.version || m.version || String(x.id), publishedAt: iso(x.created_at), channel: x.version_type === "beta" || x.version_type === "alpha" ? (x.version_type as "beta" | "alpha") : ("release" as const), gameVersions: [], loaders: [], dependencies: deps, downloads: x.downloads ?? null, changelog: null, files: [{ filename: x.name || x.file, url: `${API}/files/${x.id}/download`, size: x.size, hashes: {}, primary: true }] }));
  },
  changelog: async (id, ctx) => plain((await getJson<W>(`${API}/mods/${encodeURIComponent(id)}`, { ttl: 6 * 3600_000, ...ctx })).changelog, 10_000) || null,
};
