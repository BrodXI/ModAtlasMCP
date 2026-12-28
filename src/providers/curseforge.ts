import type { Dependency, ModRecord, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getCredential } from "../credentials.ts";
import type { GameDef } from "../games.ts";
import { getJson, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { iso, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

const API = "https://api.curseforge.com/v1";
const LOADER_IDS: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
const REL: Record<number, Dependency["kind"]> = { 1: "embedded", 2: "optional", 3: "required", 4: "optional", 5: "incompatible", 6: "embedded" };
interface CfFile { id: number; displayName: string; fileName: string; fileDate: string; releaseType: number; gameVersions: string[]; downloadCount: number; fileLength: number; downloadUrl: string | null; hashes: { value: string; algo: number }[]; dependencies: { modId: number; relationType: number }[] }
interface CfMod { id: number; gameId: number; name: string; slug: string; summary: string; links: { websiteUrl: string; sourceUrl: string | null }; downloadCount: number; thumbsUpCount?: number; categories: { name: string }[]; authors: { name: string }[]; dateCreated: string; dateModified: string; dateReleased: string; isAvailable: boolean; allowModDistribution: boolean | null; latestFilesIndexes: { gameVersion: string; modLoader?: number }[] }

function call<T>(path: string, ttl: number, ctx: Ctx): Promise<T> {
  const key = getCredential("curseforge");
  if (!key) return Promise.reject(new ProviderError("auth", "CurseForge needs a free API key (console.curseforge.com)"));
  return getJson<T>(`${API}${path}`, { headers: { "x-api-key": key }, vary: "key", ttl, ...ctx });
}
async function gameIdOf(game: GameDef, ctx: Ctx): Promise<number> {
  if (game.key === "minecraft") return 432;
  const r = await call<{ data: { id: number; slug: string }[] }>("/games?pageSize=50", 7 * 864e5, ctx);
  const m = r.data.find((x) => x.slug === game.ids.curseforge);
  if (!m) throw new ProviderError("not_found", `CurseForge does not list ${game.name}`);
  return m.id;
}
const names = Object.fromEntries(Object.entries(LOADER_IDS).map(([k, v]) => [v, k]));
const toRecord = (m: CfMod, body: string | null): ModRecord =>
  record({
    provider: "curseforge", id: String(m.id), game: m.gameId === 432 ? "minecraft" : null, name: m.name, author: m.authors[0]?.name ?? null, summary: m.summary, body, url: m.links.websiteUrl, sourceUrl: repoLink(m.links.sourceUrl),
    tags: m.categories.map((c) => c.name), downloads: m.downloadCount, likes: m.thumbsUpCount ?? null, createdAt: iso(m.dateCreated), updatedAt: iso(m.dateReleased ?? m.dateModified),
    gameVersions: [...new Set(m.latestFilesIndexes.map((f) => f.gameVersion))], loaders: [...new Set(m.latestFilesIndexes.flatMap((f) => names[f.modLoader ?? 0] ?? []))],
    deprecated: !m.isAvailable || saysDiscontinued(m.summary), extra: { slug: m.slug, allowDistribution: m.allowModDistribution },
  });
const HASH: Record<number, string> = { 1: "sha1", 2: "md5" };
const toVersion = (f: CfFile): VersionRecord => ({
  id: String(f.id), version: f.displayName, publishedAt: iso(f.fileDate), channel: ({ 1: "release", 2: "beta", 3: "alpha" } as const)[f.releaseType as 1] ?? "unknown",
  gameVersions: f.gameVersions.filter((v) => /^\d/.test(v)), loaders: f.gameVersions.map((v) => v.toLowerCase()).filter((v) => v in LOADER_IDS),
  dependencies: f.dependencies.map((d) => ({ uid: `curseforge:${d.modId}`, name: String(d.modId), kind: REL[d.relationType] ?? "optional", range: null })),
  files: [{ filename: f.fileName, url: f.downloadUrl, size: f.fileLength, hashes: Object.fromEntries(f.hashes.flatMap((h) => (HASH[h.algo] ? [[HASH[h.algo]!, h.value]] : []))), primary: true }], downloads: f.downloadCount, changelog: null,
});
interface Widget { id: number; title: string; summary: string; description: string; game: string; type: string; urls: { curseforge: string; project: string; }; created_at: string; downloads: { total: number }; categories: string[]; members: { username: string }[]; files: { id: number; display: string; name: string; type: string; versions: string[]; filesize: number; downloads: number; uploaded_at: string }[] }
/** CFWidget mirrors public project pages without a key; it can look projects up but cannot search. */
const widget = (id: string, ctx: Ctx): Promise<Widget> => getJson<Widget>(`https://api.cfwidget.com/${encodeURIComponent(id)}`, { ttl: 6 * 3600_000, ...ctx });

export const curseforge: Provider = {
  id: "curseforge", label: "CurseForge", auth: "required", credential: "curseforge",
  coverage: "Search and dependencies need a free API key. Without one, single projects can still be looked up by numeric id through CFWidget.",
  async search(q, game, ctx) {
    const gid = await gameIdOf(game, ctx);
    const r = await call<{ data: CfMod[] }>(`/mods/search?${qs({ gameId: gid, ...(gid === 432 ? { classId: 6 } : {}), searchFilter: q.text, gameVersion: q.gameVersion, modLoaderType: q.loader ? LOADER_IDS[q.loader] : null, sortField: q.sort === "updated" ? 3 : q.sort === "downloads" ? 6 : 1, sortOrder: "desc", pageSize: Math.min(q.limit, 50), index: ((q.page ?? 1) - 1) * q.limit })}`, 1800_000, ctx);
    return r.data.map((m) => ({ ...toRecord(m, null), game: game.key }));
  },
  async get(id, ctx) {
    if (!getCredential("curseforge")) {
      const w = await widget(id, ctx);
      return record({ provider: "curseforge", id: String(w.id), game: w.game === "minecraft" ? "minecraft" : null, name: w.title, author: w.members?.[0]?.username ?? null, summary: w.summary, body: plain(w.description, 60_000), url: w.urls.curseforge, sourceUrl: repoLink(w.description), tags: w.categories ?? [], downloads: w.downloads?.total ?? null, createdAt: iso(w.created_at), updatedAt: iso(w.files?.[0]?.uploaded_at), extra: { via: "cfwidget" } });
    }
    const [m, d] = await Promise.all([call<{ data: CfMod }>(`/mods/${id}`, 6 * 3600_000, ctx), call<{ data: string }>(`/mods/${id}/description`, 6 * 3600_000, ctx).catch(() => null)]);
    return toRecord(m.data, plain(d?.data ?? "", 60_000) || null);
  },
  async versions(id, ctx) {
    if (!getCredential("curseforge")) {
      const w = await widget(id, ctx);
      return [...w.files].sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at)).map((f) => ({ id: String(f.id), version: f.display, publishedAt: iso(f.uploaded_at), channel: (["release", "beta", "alpha"].includes(f.type) ? f.type : "unknown") as VersionRecord["channel"], gameVersions: f.versions.filter((v) => /^\d/.test(v)), loaders: f.versions.map((v) => v.toLowerCase()).filter((v) => v in LOADER_IDS), dependencies: [], unread: true, files: [{ filename: f.name, url: null, size: f.filesize, hashes: {}, primary: true }], downloads: f.downloads, changelog: null }));
    }
    const r = await call<{ data: CfFile[] }>(`/mods/${id}/files?pageSize=50`, 3600_000, ctx);
    return r.data.map(toVersion);
  },
  async changelog(id, ctx) {
    const v = (await this.versions(id, ctx))[0];
    if (!v) return null;
    return plain((await call<{ data: string }>(`/mods/${id}/files/${v.id}/changelog`, 864e5, ctx)).data, 8000) || null;
  },
};
