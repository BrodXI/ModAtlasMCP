import type { Dependency, ModKind, ModRecord, ProviderQuery, Side, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getJson, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { iso, onlyArgs, record, repoLink, saysDiscontinued, type Ctx, type Provider, type ReadArgs } from "./base.ts";

const API = "https://api.modrinth.com/v2";
const LOADERS = new Set(["fabric", "forge", "neoforge", "quilt", "liteloader", "modloader", "rift"]);
interface Hit { project_id: string; slug: string; title: string; author: string; description: string; categories: string[]; versions: string[]; downloads: number; follows: number; date_created: string; date_modified: string; license: string; client_side: Side; server_side: Side; project_type: string; all_project_types?: string[]; environment?: string[] }
interface Project { id: string; slug: string; title: string; description: string; body: string; categories: string[]; additional_categories: string[]; loaders: string[]; game_versions: string[]; downloads: number; followers: number; published: string; updated: string; license: { id: string }; client_side: Side; server_side: Side; source_url: string | null; issues_url: string | null; status: string; project_type: string; versions: string[]; environment?: string[]; gallery?: { url: string; title: string | null; description: string | null; featured: boolean }[]; wiki_url?: string | null; discord_url?: string | null }
interface Version { id: string; project_id: string; version_number: string; name: string; date_published: string; version_type: string; environment?: string; game_versions: string[]; loaders: string[]; downloads: number; changelog: string | null; dependencies: { project_id: string | null; version_id: string | null; dependency_type: Dependency["kind"]; file_name: string | null }[]; files: { url: string; filename: string; primary: boolean; size: number; hashes: Record<string, string> }[] }

const url = (type: string, slug: string): string => `https://modrinth.com/${type || "mod"}/${slug}`;
const fromProject = (p: Project): ModRecord =>
  record({
    provider: "modrinth", id: p.id, game: "minecraft", name: p.title, summary: p.description, body: plain(p.body, 60_000), url: url(p.project_type, p.slug), sourceUrl: repoLink(p.source_url),
    tags: [...p.categories, ...p.additional_categories].filter((c) => !LOADERS.has(c)), downloads: p.downloads, likes: p.followers, createdAt: iso(p.published), updatedAt: iso(p.updated),
    gameVersions: p.game_versions, loaders: p.loaders, clientSide: p.client_side, serverSide: p.server_side, license: p.license?.id ?? null,
    ...(kindOf(p.project_type) ? { kind: kindOf(p.project_type)! } : {}),
    deprecated: p.status === "archived" || saysDiscontinued(p.description), extra: { slug: p.slug, projectType: p.project_type, issues: p.issues_url ?? undefined, versionCount: p.versions.length, ...(p.environment?.length ? { environment: p.environment } : {}), ...(p.gallery?.length ? { galleryCount: p.gallery.length } : {}) },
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

/** Modrinth keeps each kind of content in its own catalogue; a request for one must not be answered from another. */
const TYPES: Partial<Record<ModKind, string[]>> = { modpack: ["modpack"], resource: ["resourcepack", "shader"] };
export function projectTypes(q: Pick<ProviderQuery, "kinds" | "text">): string[] {
  if (q.kinds?.length) return [...new Set(q.kinds.flatMap((k) => TYPES[k] ?? ["mod", "datapack"]))];
  const said = [/\bshaders?\b/i.test(q.text) && "shader", /\b(?:resource|texture)[ -]?packs?\b/i.test(q.text) && "resourcepack"].filter((x): x is string => !!x);
  return ["mod", "datapack", ...said];
}
const SORTS = new Set(["relevance", "downloads", "follows", "newest", "updated"]);
/** Facet groups are AND-ed, the entries inside one are OR-ed. */
export function facetsFor(q: Pick<ProviderQuery, "kinds" | "text" | "gameVersion" | "loader" | "tags" | "category">, environment?: string): string[][] {
  const types = projectTypes(q);
  const out = [types.map((t) => `project_type:${t}`)];
  if (q.gameVersion) out.push([`versions:${q.gameVersion}`]);
  if (q.loader) {
    const loaders = q.loader === "quilt" ? ["quilt", "fabric"] : [q.loader]; // Quilt runs Fabric mods
    // Shaders and resource packs carry no mod loader, and datapacks run on any of them.
    out.push([...loaders.map((l) => `categories:${l}`), ...types.filter((t) => t !== "mod" && t !== "modpack").map((t) => `project_type:${t}`), ...(types.includes("datapack") ? ["categories:datapack"] : [])]);
  }
  for (const c of [q.category, ...(q.tags ?? [])]) if (c) out.push([`categories:${c.trim().toLowerCase().replace(/\s+/g, "-")}`]);
  if (environment) out.push([`environment:${environment}`]);
  return out;
}
/** Accepts an id, a slug, modrinth:<id> or a modrinth.com page link. */
export function modrinthRef(s: string): string {
  const m = /^(?:modrinth:|https?:\/\/(?:www\.)?modrinth\.com\/(?:mod|modpack|resourcepack|shader|plugin|datapack|project)\/)?([\w!@$().+-]{2,64})(?:[/?#].*)?$/.exec(s.trim());
  if (!m) throw new ProviderError("not_found", "expected a Modrinth id, slug or project link");
  return m[1]!;
}
const algorithm = (hashes: readonly string[]): "sha1" | "sha512" => {
  const n = new Set(hashes.map((h) => h.length));
  if (!hashes.length || n.size !== 1) throw new ProviderError("unsupported", "pass hashes of one kind: all sha1 or all sha512");
  return n.has(40) ? "sha1" : "sha512";
};
const post = <T,>(path: string, body: object, ctx: Ctx): Promise<T> => getJson<T>(`${API}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ttl: 3600_000, ...ctx });
/** Which published version each file is. Unknown hashes are simply absent from the answer. */
export async function modrinthByHash(hashes: string[], ctx: Ctx): Promise<Record<string, VersionRecord & { uid: string }>> {
  const list = hashes.map((h) => h.toLowerCase());
  const r = await post<Record<string, Version>>("version_files", { hashes: list, algorithm: algorithm(list) }, ctx);
  return Object.fromEntries(Object.entries(r).map(([h, v]) => [h, { ...toVersion(v), uid: `modrinth:${v.project_id}` }]));
}
const brief = (v: VersionRecord): object => ({ id: v.id, version: v.version, published: v.publishedAt?.slice(0, 10), channel: v.channel, gameVersions: v.gameVersions, loaders: v.loaders, dependencies: v.dependencies.map((d) => ({ uid: d.uid, kind: d.kind, ...(d.versionId ? { versionId: d.versionId } : {}) })), files: v.files.map((f) => ({ name: f.filename, size: f.size, sha512: f.hashes.sha512, primary: f.primary })) });
async function inspect(op: string, a: ReadArgs, ctx: Ctx): Promise<unknown> {
  const { game: _g, ...args } = a;
  const project = (): string => { if (!args.locator) throw new ProviderError("unsupported", "pass the project as locator"); return encodeURIComponent(modrinthRef(args.locator)); };
  const limit = Math.min(args.limit ?? 20, 50), page = args.page ?? 1;
  switch (op) {
    case "catalogue": {
      onlyArgs(args, "query", "kind", "gameVersion", "loader", "category", "tags", "platform", "providerSort", "limit", "page");
      if (args.providerSort && !SORTS.has(args.providerSort)) throw new ProviderError("unsupported", `providerSort is one of ${[...SORTS].join(", ")}`);
      const facets = facetsFor({ text: "", kinds: null, gameVersion: args.gameVersion ?? null, loader: args.loader ?? null, tags: args.tags ?? [], ...(args.category ? { category: String(args.category) } : {}) }, args.platform);
      if (args.kind) {
        facets[0] = [`project_type:${args.kind}`];
        // The loader rule above was written for mods; other kinds have no mod loader to filter on.
        if (args.loader && args.kind !== "mod" && args.kind !== "modpack" && args.kind !== "plugin") facets.splice(args.gameVersion ? 2 : 1, 1);
      }
      const r = await getJson<{ hits: Hit[]; total_hits: number }>(`${API}/search?${qs({ query: args.query, limit, offset: (page - 1) * limit, index: args.providerSort ?? (args.query ? "relevance" : "downloads"), facets: JSON.stringify(facets) })}`, { ttl: 1800_000, ...ctx });
      return { total: r.total_hits, page, items: r.hits.map((h) => ({ uid: `modrinth:${h.project_id}`, name: h.title, author: h.author, type: h.project_type, summary: h.description, downloads: h.downloads, follows: h.follows, updated: h.date_modified.slice(0, 10), environment: h.environment, categories: h.categories })) };
    }
    case "versions": {
      onlyArgs(args, "locator", "gameVersion", "loader", "limit", "page");
      const r = await getJson<Version[]>(`${API}/project/${project()}/version?${qs({ include_changelog: "false", ...(args.gameVersion ? { game_versions: JSON.stringify([args.gameVersion]) } : {}), ...(args.loader ? { loaders: JSON.stringify([args.loader]) } : {}) })}`, { ttl: 3600_000, ...ctx });
      return { total: r.length, page, items: r.slice((page - 1) * limit, page * limit).map((v) => ({ ...brief(toVersion(v)), environment: v.environment })) };
    }
    case "dependencies": {
      onlyArgs(args, "locator");
      const r = await getJson<{ projects: Project[]; versions: Version[] }>(`${API}/project/${project()}/dependencies`, { ttl: 6 * 3600_000, ...ctx });
      return { note: "every project any version of this one has ever referred to; use versions for one release's own list", items: r.projects.map((p) => ({ uid: `modrinth:${p.id}`, name: p.title, type: p.project_type, loaders: p.loaders, environment: p.environment })) };
    }
    case "gallery": {
      onlyArgs(args, "locator", "limit");
      const p = await getJson<Project>(`${API}/project/${project()}`, { ttl: 6 * 3600_000, ...ctx });
      return { name: p.title, total: p.gallery?.length ?? 0, items: (p.gallery ?? []).slice(0, limit).map((g) => ({ url: g.url, title: g.title, description: g.description, featured: g.featured })) };
    }
    case "identify": {
      onlyArgs(args, "hashes");
      const hashes = (args.hashes ?? []).map((h) => h.toLowerCase());
      const r = await modrinthByHash(hashes, ctx);
      return { identified: Object.entries(r).map(([hash, v]) => ({ hash, uid: v.uid, ...brief(v) })), unknown: hashes.filter((h) => !r[h]) };
    }
    case "updates": {
      onlyArgs(args, "hashes", "gameVersion", "loader");
      if (!args.gameVersion || !args.loader) throw new ProviderError("unsupported", "updates needs gameVersion and loader");
      const hashes = (args.hashes ?? []).map((h) => h.toLowerCase()), algo = algorithm(hashes);
      const [now, next] = await Promise.all([modrinthByHash(hashes, ctx), post<Record<string, Version>>("version_files/update", { hashes, algorithm: algo, loaders: [args.loader], game_versions: [args.gameVersion] }, ctx)]);
      return { items: hashes.map((h) => ({ hash: h, installed: now[h]?.version ?? null, newest: next[h]?.version_number ?? null, uid: now[h]?.uid ?? null, status: !now[h] ? "unknown file" : !next[h] ? `no version for ${args.loader} ${args.gameVersion}` : next[h].id === now[h].id ? "current" : "update available" })) };
    }
    case "vocabulary": {
      onlyArgs(args, "kind");
      const [cats, loaders] = await Promise.all([getJson<{ name: string; project_type: string; header: string }[]>(`${API}/tag/category`, { ttl: 7 * 864e5, ...ctx }), getJson<{ name: string; supported_project_types: string[] }[]>(`${API}/tag/loader`, { ttl: 7 * 864e5, ...ctx })]);
      const kind = args.kind ?? "mod";
      return { kind, categories: cats.filter((c) => c.project_type === kind).map((c) => c.name), loaders: loaders.filter((l) => l.supported_project_types.includes(kind)).map((l) => l.name), sorts: [...SORTS] };
    }
  }
  throw new ProviderError("unsupported", `unknown operation ${op}`);
}

export const modrinth: Provider = {
  id: "modrinth", label: "Modrinth", auth: "none", credential: null,
  coverage: "Complete public API: mods, datapacks, modpacks, resource packs and shaders; versions, dependencies, changelogs, galleries and file hashes.",
  filters: ["category", "tags", "providerSort"],
  operations: {
    catalogue: "browse or search with native sort (query, kind mod|modpack|resourcepack|shader|datapack|plugin, gameVersion, loader, category, tags, platform = environment such as client_only, providerSort)",
    versions: "releases with files and dependencies (locator, gameVersion, loader)", dependencies: "all related projects (locator)", gallery: "screenshots (locator)",
    identify: "which release a file is (hashes: sha1 or sha512)", updates: "newest fitting release for installed files (hashes, gameVersion, loader)", vocabulary: "valid categories and loaders (kind)",
  },
  inspect,
  async search(q, _g, ctx) {
    if (q.providerSort && !SORTS.has(q.providerSort)) throw new ProviderError("unsupported", `Modrinth sorts by ${[...SORTS].join(", ")}`);
    const r = await getJson<{ hits: Hit[] }>(`${API}/search?${qs({ query: q.text, limit: Math.min(q.limit, 100), offset: ((q.page ?? 1) - 1) * q.limit, index: q.providerSort ?? (q.sort === "updated" ? "updated" : q.sort === "downloads" ? "downloads" : "relevance"), facets: JSON.stringify(facetsFor(q)) })}`, { ttl: 1800_000, ...ctx });
    return r.hits.map((h) => record({
      provider: "modrinth", id: h.project_id, game: "minecraft", name: h.title, author: h.author, summary: h.description, url: url(h.project_type, h.slug),
      tags: h.categories.filter((c) => !LOADERS.has(c)), loaders: h.categories.filter((c) => LOADERS.has(c)), gameVersions: h.versions, downloads: h.downloads, likes: h.follows,
      createdAt: iso(h.date_created), updatedAt: iso(h.date_modified), license: h.license, clientSide: h.client_side, serverSide: h.server_side, deprecated: saysDiscontinued(h.description), extra: { slug: h.slug, projectType: h.project_type, ...(h.environment?.length && !h.environment.includes("unknown") ? { environment: h.environment } : {}) },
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
  async fits(id, { gameVersion, loader }, ctx) {
    // Loaders whose releases may run here without being a build for this loader.
    const also = loader === "quilt" ? ["fabric"] : loader === "neoforge" && gameVersion === "1.20.1" ? ["forge"] : [];
    const r = await getJson<Version[]>(`${API}/project/${encodeURIComponent(id)}/version?${qs({ include_changelog: "false", game_versions: JSON.stringify([gameVersion]), loaders: JSON.stringify([loader, ...also, "datapack"]) })}`, { ttl: 1800_000, ...ctx });
    if (r.some((v) => v.loaders.includes(loader) || v.loaders.includes("datapack"))) return true;
    return r.length ? null : false;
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
