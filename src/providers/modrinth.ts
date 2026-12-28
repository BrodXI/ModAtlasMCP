import type { Dependency, ModRecord, Side, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getJson, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { iso, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

const API = "https://api.modrinth.com/v2";
const LOADERS = new Set(["fabric", "forge", "neoforge", "quilt", "liteloader", "modloader", "rift"]);
interface Hit { project_id: string; slug: string; title: string; author: string; description: string; categories: string[]; versions: string[]; downloads: number; follows: number; date_created: string; date_modified: string; license: string; client_side: Side; server_side: Side; project_type: string }
interface Project { id: string; slug: string; title: string; description: string; body: string; categories: string[]; additional_categories: string[]; loaders: string[]; game_versions: string[]; downloads: number; followers: number; published: string; updated: string; license: { id: string }; client_side: Side; server_side: Side; source_url: string | null; issues_url: string | null; status: string; project_type: string; versions: string[] }
interface Version { id: string; project_id: string; version_number: string; name: string; date_published: string; version_type: string; game_versions: string[]; loaders: string[]; downloads: number; changelog: string | null; dependencies: { project_id: string | null; version_id: string | null; dependency_type: Dependency["kind"]; file_name: string | null }[]; files: { url: string; filename: string; primary: boolean; size: number; hashes: Record<string, string> }[] }

const url = (type: string, slug: string): string => `https://modrinth.com/${type || "mod"}/${slug}`;
const fromProject = (p: Project): ModRecord =>
  record({
    provider: "modrinth", id: p.id, game: "minecraft", name: p.title, summary: p.description, body: plain(p.body, 60_000), url: url(p.project_type, p.slug), sourceUrl: repoLink(p.source_url),
    tags: [...p.categories, ...p.additional_categories].filter((c) => !LOADERS.has(c)), downloads: p.downloads, likes: p.followers, createdAt: iso(p.published), updatedAt: iso(p.updated),
    gameVersions: p.game_versions, loaders: p.loaders, clientSide: p.client_side, serverSide: p.server_side, license: p.license?.id ?? null,
    ...(kindOf(p.project_type) ? { kind: kindOf(p.project_type)! } : {}),
    deprecated: p.status === "archived" || saysDiscontinued(p.description), extra: { slug: p.slug, issues: p.issues_url ?? undefined, versionCount: p.versions.length },
  });
export const toVersion = (v: Version): VersionRecord => ({
  id: v.id, version: v.version_number, publishedAt: iso(v.date_published), channel: (["release", "beta", "alpha"].includes(v.version_type) ? v.version_type : "unknown") as VersionRecord["channel"],
  gameVersions: v.game_versions, loaders: v.loaders, downloads: v.downloads, changelog: v.changelog ? plain(v.changelog, 4000) : null,
  dependencies: v.dependencies.map((d) => ({ uid: d.project_id ? `modrinth:${d.project_id}` : null, name: d.file_name ?? d.project_id ?? "unknown", kind: d.dependency_type, range: null, versionId: d.version_id })),
  files: v.files.map((f) => ({ filename: f.filename, url: f.url, size: f.size, hashes: f.hashes, primary: f.primary })),
});
const kindOf = (t: string): "modpack" | "resource" | undefined => (t === "modpack" ? "modpack" : t === "resourcepack" || t === "shader" ? "resource" : undefined);

/** Fetches many projects in one request; used to name dependencies without a call each. */
export async function modrinthProjects(ids: string[], ctx: Ctx): Promise<ModRecord[]> {
  const out: ModRecord[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const r = await getJson<Project[]>(`${API}/projects?${qs({ ids: JSON.stringify(ids.slice(i, i + 100)) })}`, { ttl: 6 * 3600_000, ...ctx });
    out.push(...r.map(fromProject));
  }
  return out;
}

export const modrinth: Provider = {
  id: "modrinth", label: "Modrinth", auth: "none", credential: null,
  coverage: "Complete public API: search, versions, dependencies, changelogs, file hashes.",
  async search(q, _g, ctx) {
    const facets: string[][] = [["project_type:mod"]];
    if (q.gameVersion) facets.push([`versions:${q.gameVersion}`]);
    // Quilt runs Fabric mods, so a Quilt search accepts both.
    if (q.loader) facets.push(q.loader === "quilt" ? ["categories:quilt", "categories:fabric"] : [`categories:${q.loader}`]);
    const r = await getJson<{ hits: Hit[] }>(`${API}/search?${qs({ query: q.text, limit: Math.min(q.limit, 100), offset: ((q.page ?? 1) - 1) * q.limit, index: q.sort === "updated" ? "updated" : q.sort === "downloads" ? "downloads" : "relevance", facets: JSON.stringify(facets) })}`, { ttl: 1800_000, ...ctx });
    return r.hits.map((h) => record({
      provider: "modrinth", id: h.project_id, game: "minecraft", name: h.title, author: h.author, summary: h.description, url: url(h.project_type, h.slug),
      tags: h.categories.filter((c) => !LOADERS.has(c)), loaders: h.categories.filter((c) => LOADERS.has(c)), gameVersions: h.versions, downloads: h.downloads, likes: h.follows,
      createdAt: iso(h.date_created), updatedAt: iso(h.date_modified), license: h.license, clientSide: h.client_side, serverSide: h.server_side, deprecated: saysDiscontinued(h.description), extra: { slug: h.slug },
      ...(kindOf(h.project_type) ? { kind: kindOf(h.project_type)! } : {}),
    }));
  },
  async get(id, ctx) {
    return fromProject(await getJson<Project>(`${API}/project/${encodeURIComponent(id)}`, { ttl: 6 * 3600_000, ...ctx }));
  },
  async versions(id, ctx) {
    const r = await getJson<Version[]>(`${API}/project/${encodeURIComponent(id)}/version?include_changelog=false`, { ttl: 3600_000, ...ctx });
    return r.map(toVersion);
  },
  async changelog(id, ctx) {
    const r = await getJson<Version[]>(`${API}/project/${encodeURIComponent(id)}/version`, { ttl: 6 * 3600_000, ...ctx });
    return r.slice(0, 10).map((v) => `## ${v.version_number} (${v.date_published.slice(0, 10)}, ${v.game_versions.slice(-3).join("/")})\n${plain(v.changelog ?? "", 2500) || "(no text)"}`).join("\n\n") || null;
  },
};
/** Loads specific versions by id, for pinned dependencies. */
export async function modrinthVersion(id: string, ctx: Ctx): Promise<VersionRecord & { uid: string }> {
  const v = await getJson<Version>(`${API}/version/${id}`, { ttl: 30 * 864e5, ...ctx });
  if (!v.project_id) throw new ProviderError("bad_response", "version without project");
  return { ...toVersion(v), uid: `modrinth:${v.project_id}` };
}
