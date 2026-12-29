import type { ModRecord } from "../types.ts";
import { getCredential } from "../credentials.ts";
import { getJson, getText, qs } from "../util/http.ts";
import { plain, stemmed } from "../util/text.ts";
import { pickAsset } from "./assets.ts";
import { iso, record, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

const API = "https://gitlab.com/api/v4";
interface P { id: number; path_with_namespace: string; name: string; description: string | null; web_url: string; star_count: number; forks_count: number; open_issues_count?: number; created_at: string; last_activity_at: string; topics?: string[]; archived?: boolean; readme_url: string | null; namespace: { name: string }; forked_from_project?: { path_with_namespace: string } }
const gl = <T,>(path: string, ttl: number, ctx: Ctx): Promise<T> => {
  const t = getCredential("gitlab");
  return getJson<T>(`${API}${path}`, { ...(t ? { headers: { "private-token": t } } : {}), vary: t ? "key" : "", ttl, ...ctx });
};
const toRecord = (p: P, game: string | null, body: string | null): ModRecord =>
  record({ provider: "gitlab", id: p.path_with_namespace, game, name: p.name, author: p.namespace.name, summary: p.description ?? "", body, url: p.web_url, sourceUrl: p.web_url, tags: p.topics ?? [], likes: p.star_count, createdAt: iso(p.created_at), updatedAt: iso(p.last_activity_at), deprecated: !!p.archived || saysDiscontinued(p.description ?? ""), extra: { forks: p.forks_count, openIssues: p.open_issues_count, forkOf: p.forked_from_project?.path_with_namespace } });
export const gitlab: Provider = {
  id: "gitlab", label: "GitLab", auth: "optional", credential: "gitlab",
  coverage: "Anonymous project search matches names and descriptions only. Few mods live here; mainly useful for Minecraft.",
  async search(q, game, ctx) {
    const r = await gl<P[]>(`/projects?${qs({ search: q.text, per_page: Math.min(q.limit, 50), page: q.page ?? 1, order_by: q.sort === "updated" ? "last_activity_at" : "star_count", simple: "false" })}`, 3600_000, ctx);
    // GitLab has no game field: keep only projects that name the game or its loaders themselves.
    const names = [game.ids.gitlab!, ...game.loaders].map((n) => stemmed(n).trim());
    return r.filter((p) => { const t = stemmed(`${p.path_with_namespace} ${p.description ?? ""} ${(p.topics ?? []).join(" ")}`); return names.some((n) => t.includes(` ${n} `)); }).map((p) => toRecord(p, game.key, null));
  },
  async get(id, ctx) {
    const p = await gl<P>(`/projects/${encodeURIComponent(id)}`, 6 * 3600_000, ctx);
    const md = p.readme_url ? await getText(p.readme_url.replace("/-/blob/", "/-/raw/"), { ttl: 864e5, retries: 0, ...ctx }).catch(() => null) : null;
    return toRecord(p, null, md && !/^\s*<!doctype/i.test(md.text) ? plain(md.text, 60_000) : null);
  },
  async versions(id, ctx) {
    const r = await gl<{ tag_name: string; released_at: string; upcoming_release?: boolean; description: string | null; assets: { links: { name: string; direct_asset_url: string }[] } }[]>(`/projects/${encodeURIComponent(id)}/releases?per_page=20`, 3600_000, ctx);
    if (!r.length) {
      // Many projects only tag. A tag names a version but publishes nothing to install, so no file is claimed.
      const tags = await gl<{ name: string; message: string | null; commit: { committed_date: string } }[]>(`/projects/${encodeURIComponent(id)}/repository/tags?per_page=20`, 3600_000, ctx);
      return tags.map((v) => ({ id: v.name, version: v.name, publishedAt: iso(v.commit?.committed_date), channel: "unknown" as const, gameVersions: [], loaders: [], dependencies: [], downloads: null, changelog: plain(v.message, 4000) || null, files: [] }));
    }
    return r.map((v) => { const main = pickAsset(v.assets.links.map((l) => l.name)); return ({ id: v.tag_name, version: v.tag_name, publishedAt: iso(v.released_at), channel: v.upcoming_release ? ("unknown" as const) : ("release" as const), gameVersions: [], loaders: [], dependencies: [], downloads: null, changelog: plain(v.description, 4000) || null, files: v.assets.links.map((l, i) => ({ filename: l.name, url: l.direct_asset_url, size: null, hashes: {}, primary: i === main })) }); });
  },
  async changelog(id, ctx) {
    return (await this.versions(id, ctx)).slice(0, 10).map((v) => `## ${v.version}\n${v.changelog ?? "(no text)"}`).join("\n\n") || null;
  },
};
