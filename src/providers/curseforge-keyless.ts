/** Public project lookups, not an anonymous CurseForge catalogue. No CF payload is persisted. */
import { store } from "../db.ts";
import type { GameDef } from "../games.ts";
import { ProviderError, type ModRecord, type ProviderQuery, type VersionRecord } from "../types.ts";
import { getJson } from "../util/http.ts";
import { editDistance, normName, plain, words } from "../util/text.ts";
import { iso, record, type Ctx } from "./base.ts";

const WIDGET = "https://api.cfwidget.com/";
const BOOKMARKS = "curseforge:user-entered-project-locators:v1";
const MAX_LOCATORS = 256;
const SEGMENT = /^[a-z0-9][a-z0-9_-]{0,119}$/i;
const ID = /^[1-9]\d{0,11}$/;
const RESERVED = new Set(["author", "authors", "members", "search", "api", "projects", "legacy", "profile"]);
const LOADERS = new Set(["forge", "neoforge", "fabric", "quilt", "liteloader", "rift", "cauldron"]);
const isGameVersion = (s: string): boolean => !LOADERS.has(s.toLowerCase()) && !/^(client|server)$/i.test(s);
type DiscoveryQuery = ProviderQuery & { classId?: string; category?: string; providerSort?: string; platform?: string };
function projectGameSlug(game: GameDef & { curseforgeSlug?: string }): string {
  return game.curseforgeSlug ?? (game.ids.curseforge && !ID.test(game.ids.curseforge) ? game.ids.curseforge : game.key);
}
const staleAfter = 24 * 3600_000;
const fail = (message: string): never => { throw new ProviderError("unsupported", message); };
const bad = (message: string): never => { throw new ProviderError("bad_response", message); };
function check(ctx: Ctx) { if (ctx.signal?.aborted) throw new ProviderError("cancelled", "CurseForge lookup cancelled"); }
type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => x !== null && typeof x === "object" && !Array.isArray(x) ? x as Obj : {};
const count = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null;
const positive = (x: unknown) => { const n = count(x); return n && ID.test(String(n)) ? n : null; };
const str = (x: unknown, max = 300) => typeof x === "string" ? plain(x, max) : "";
const stringList = (x: unknown, max = 128) => Array.isArray(x) ? [...new Set(x.slice(0, max).map(v => str(v, 100)).filter(Boolean))] : [];
function observed(raw: unknown): { sourceObservedAt: string | null; discoveryCoverage: "stale" | "partial"; } {
  let value = iso(typeof raw === "string" ? raw : null);
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw <= Date.now() + 86_400_000)
    value = iso(new Date(raw < 1e11 ? raw * 1000 : raw).toISOString());
  return { sourceObservedAt: value, discoveryCoverage: value && Date.now() - Date.parse(value) > staleAfter ? "stale" : "partial" };
}

/** Strip URL trackers. Refuse non-project paths rather than passing arbitrary data to the widget. */
function locator(input: string): string | null {
  const s = input.trim();
  if (ID.test(s)) return s;
  if (s.length > 1000 || /[\\\u0000-\u0020]/.test(s)) return null;
  let raw = s;
  if (/^https?:\/\//i.test(s)) {
    // URL normalizes dot segments; reject ambiguous *raw* paths before that happens.
    if (/[\\%]/.test(s.split(/[?#]/, 1)[0]!) || /(?:^|\/)\.{1,2}(?=\/|$)/.test(s)) return null;
    let u: URL; try { u = new URL(s); } catch { return null; }
    if (!["www.curseforge.com", "curseforge.com"].includes(u.hostname) || u.port || u.username || u.password) return null;
    raw = u.pathname;
  }
  const p = raw.replace(/^\/|\/$/g, "").split("/");
  if (p.length !== 3 || !p.every(v => SEGMENT.test(v)) || RESERVED.has(p[0]!.toLowerCase())) return null;
  return p.map(v => v.toLowerCase()).join("/");
}
const bookmarks = (): string[] => {
  const v = store().kv<unknown>(BOOKMARKS);
  return Array.isArray(v) ? v.slice(0, MAX_LOCATORS).filter((x): x is string => typeof x === "string" && locator(x) === x) : [];
};
/** Explicit opt-in; never invoked by get/search/versions, and never pass provider-returned data here. */
export function rememberCurseForgeLocator(input: string): { locator: string; count: number; } {
  const key = locator(input) ?? fail("Bookmark a numeric CurseForge ID, full project URL or game/category/slug.");
  return store().tx(() => {
    const entries = bookmarks();
    if (!entries.includes(key)) {
      if (entries.length >= MAX_LOCATORS) fail("Your 256 CurseForge locator bookmarks are full. Remove one first.");
      store().setKv(BOOKMARKS, [...entries, key]);
      return { locator: key, count: entries.length + 1 };
    }
    return { locator: key, count: entries.length };
  });
}
export function forgetCurseForgeLocator(input: string): boolean {
  const key = locator(input); if (!key) return false;
  return store().tx(() => { const list = bookmarks(); if (!list.includes(key)) return false; store().setKv(BOOKMARKS, list.filter(x => x !== key)); return true; });
}
function resolveRef(input: string): string {
  const key = locator(input);
  if (key) return key;
  if (SEGMENT.test(input)) {
    const hits = bookmarks().filter(b => b.endsWith("/" + input.toLowerCase()));
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) fail("Ambiguous slug across bookmarked CurseForge projects. Use its full URL.");
  }
  return fail("Provide a CurseForge numeric ID, game/category/slug, full project URL or previously bookmarked unique slug. A bare slug does not identify its game or category.");
}
const request = (path: string, ctx: Ctx) => {
  check(ctx);
  return getJson<unknown>(WIDGET + path, { ...ctx, ttl: 0, retries: 0, timeout: 7000, maxBytes: 8e6 });
};
type Project = { data: Obj; key: string; id: number; name: string; game: string; };
async function widget(key: string, ctx: Ctx): Promise<Project> {
  const data = obj(await request(key, ctx)), id = positive(data.id), name = str(data.title), game = str(data.game).toLowerCase();
  const urlValue = obj(data.urls).curseforge;
  const actualKey = typeof urlValue === "string" ? locator(urlValue) : null;
  if (!id || !name || !SEGMENT.test(game) || !actualKey?.includes("/") || actualKey.split("/")[0] !== game)
    return bad("Incomplete or invalid CFWidget project response; project identity could not be verified.");
  const requested = key.split("/");
  if (ID.test(key) ? String(id) !== key : actualKey !== key && !(requested.length === 3 && String(id) === requested[2] && actualKey.split("/").slice(0, 2).join("/") === requested.slice(0, 2).join("/")))
    return bad("CFWidget returned a different project for the requested ID/path.");
  return { data, key: actualKey, id, name, game };
}
function versions(p: Project): VersionRecord[] {
  if (!Array.isArray(p.data.files)) return bad("CFWidget did not provide a file list.");
  return p.data.files.map(raw => {
    const f = obj(raw), id = positive(f.id), name = str(f.name, 400);
    if (!id || !name) return bad("CFWidget returned a file without a valid identity.");
    const labels = stringList(f.versions), channel = str(f.type).toLowerCase();
    return {
      id: String(id), version: str(f.display) || name, publishedAt: iso(str(f.uploaded_at)),
      channel: (channel === "release" || channel === "beta" || channel === "alpha") ? channel : "unknown",
      gameVersions: labels.filter(isGameVersion), loaders: labels.map(v => v.toLowerCase()).filter(v => LOADERS.has(v)),
      unread: true, dependencies: [], files: [{ filename: name, url: null, size: count(f.filesize), hashes: {}, primary: true }], downloads: null, changelog: null
    } satisfies VersionRecord;
  }).sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
}
const unique = (vs: string[]) => [...new Set(vs)];
function asRecord(p: Project): ModRecord {
  const w = p.data, members = Array.isArray(w.members) ? w.members.map(obj) : [];
  // Large projects can have thousands of releases. Details only need their tag union and newest timestamp.
  const gameVersions = new Set<string>(), loaders = new Set<string>();
  let latest: string | null = null;
  for (const raw of Array.isArray(w.files) ? w.files : []) {
    const f = obj(raw), date = iso(str(f.uploaded_at));
    if (date && (!latest || date > latest)) latest = date;
    for (const v of stringList(f.versions)) {
      if (LOADERS.has(v.toLowerCase())) loaders.add(v.toLowerCase());
      else if (isGameVersion(v)) gameVersions.add(v);
    }
  }
  const owner = members.find(m => /^(owner|project owner)$/i.test(str(m.title ?? m.role))) ?? members[0];
  const tags = stringList(w.categories); const projectType = str(w.type);
  return record({
    provider: "curseforge", id: String(p.id), name: p.name, game: p.game, author: str(owner?.username) || null, url: "https://www.curseforge.com/" + p.key,
    summary: str(w.summary, 700), body: str(w.description, 60_000) || null, tags: unique([...tags, ...(projectType ? [projectType] : [])]),
    downloads: count(obj(w.downloads).total), createdAt: iso(str(w.created_at)), updatedAt: latest,
    gameVersions: [...gameVersions], loaders: [...loaders],
    extra: {
      slug: p.key.split("/")[2], projectPath: p.key, discoverySource: "cfwidget", ...observed(w.last_fetch),
      discoveryNote: "Partial third-party metadata. Global coverage, dependencies, direct downloads and distribution rights are unknown."
    }
  });
}

function modrinthRef(input: string): string | null {
  const p = input.match(/^modrinth:([a-zA-Z0-9_-]{1,96})$/);
  if (p) return p[1]!;
  const m = input.match(/^https:\/\/(?:www\.)?modrinth\.com\/(?:mod|modpack|resourcepack|shader|plugin|datapack)\/([a-zA-Z0-9_-]{1,96})\/?(?:[?#].*)?$/);
  return m?.[1] ?? null;
}
function publishedLinks(text: string, host: "curseforge" | "modrinth"): string[] {
  // Only literal, well-delimited project links. Do not treat a URL embedded in a query string as endorsement.
  const found = text.slice(0, 160_000).matchAll(/(?:^|[\s"'(<\[])(https:\/\/(?:www\.)?(?:curseforge|modrinth)\.com\/[a-zA-Z0-9_/-]+)(?=$|[\s"')>\]?#])/g);
  return unique([...found].map(m => host === "curseforge" ? locator(m[1]!) : modrinthRef(m[1]!)).filter((x): x is string => !!x));
}
async function crossReference(ref: string, ctx: Ctx): Promise<Project> {
  check(ctx);
  const mr = obj(await getJson<unknown>("https://api.modrinth.com/v2/project/" + encodeURIComponent(ref), { ...ctx, ttl: 3600_000, retries: 0, maxBytes: 2e6 }));
  if (!mr.id || !mr.slug || (mr.id !== ref && mr.slug !== ref) || typeof mr.title !== "string") return bad("Modrinth project identity did not match its lookup.");
  const keys = publishedLinks(String(mr.body ?? ""), "curseforge").filter(k => k.startsWith("minecraft/"));
  if (keys.length > 3) fail("Too many candidate links to identify a single cross-provider project. Supply the exact CurseForge URL.");
  const matches: Project[] = [];
  for (const k of keys) {
    let p: Project;
    try { p = await widget(k, ctx); } catch (e) { if (e instanceof ProviderError && e.kind === "not_found") continue; throw e; }
    const rev = publishedLinks(String(p.data.description ?? ""), "modrinth");
    if (normName(p.name) === normName(mr.title) && rev.some(x => x === mr.id || x === mr.slug)) matches.push(p);
  }
  return matches.length === 1 ? matches[0]! : fail("No unique CurseForge identity corroborated by reciprocal project links and matching names. Supply the CurseForge URL; similar names alone are not evidence.");
}
export async function getCurseForgeKeyless(id: string, ctx: Ctx): Promise<ModRecord> {
  const mr = modrinthRef(id); if (!mr) return asRecord(await widget(resolveRef(id), ctx));
  const r = asRecord(await crossReference(mr, ctx)); r.extra.crossProviderEvidence = { modrinth: mr, basis: "Reciprocal published project links and matching names; uploader identity is not independently verified." }; return r;
}
export async function versionsCurseForgeKeyless(id: string, ctx: Ctx): Promise<VersionRecord[]> {
  const mr = modrinthRef(id);
  return versions(mr ? await crossReference(mr, ctx) : await widget(resolveRef(id), ctx));
}

export async function getCurseForgeAuthorKeyless(input: string, ctx: Ctx, limit = 20, offset = 0) {
  const ref = input.trim(); if (!/^[\w.-]{1,64}$/.test(ref) || ref === "." || ref === ".." || (/^\d+$/.test(ref) && !ID.test(ref)))
    return fail("Use a valid CurseForge author ID or username.");
  const a = obj(await request("author/" + (ID.test(ref) ? "" : "search/") + encodeURIComponent(ref), ctx));
  const id = positive(a.id), username = str(a.username, 100);
  if (!id || !username || !Array.isArray(a.projects) || (ID.test(ref) ? String(id) !== ref : username.toLowerCase() !== ref.toLowerCase())) return bad("CFWidget returned an invalid or mismatched author.");
  const start = bounded(offset, 0, 1_000_000, 0), size = bounded(limit, 1, 100, 20);
  const projects = a.projects.slice(start, start + size).map(value => { const p = obj(value), pid = positive(p.id), name = str(p.name); if (!pid || !name) return bad("Invalid project in CFWidget author response."); return { id: pid, name }; });
  return { id, username, projects, offset: start, totalKnown: a.projects.length, nextOffset: start + size < a.projects.length ? start + size : null, ...observed(a.last_fetch), discoverySource: "cfwidget", discoveryNote: "Only projects currently known to CFWidget; incomplete author catalogue." };
}
function bounded(n: number | undefined, min: number, max: number, def: number) { return typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : def; }
function relevance(key: string, text: string): number {
  const slug = key.split("/").at(-1)!, a = normName(slug), b = normName(text);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (b.length >= 3 && a.includes(b)) return 82;
  const parts = words(text).slice(0, 10), terms = new Set(words(slug));
  if (parts.length && parts.every(x => terms.has(x))) return 80;
  const d = editDistance(a, b, 2); return d === 1 && b.length >= 3 ? 72 : d === 2 && b.length >= 6 ? 65 : 0;
}
function filters(p: Project, q: DiscoveryQuery, game: GameDef): boolean {
  if (p.game !== projectGameSlug(game)) return false;
  const className = str(p.data.type).toLowerCase(), section = p.key.split("/")[1]!;
  if (q.classId && ![className, section].includes(q.classId.toLowerCase())) return false;
  if (q.category && !stringList(p.data.categories).some(c => c.toLowerCase() === q.category?.toLowerCase())) return false;
  if (q.gameVersion || q.loader) {
    if (!Array.isArray(p.data.files) || !p.data.files.some(row => {
      const f = obj(row), labels = stringList(f.versions);
      if (!positive(f.id) || !str(f.name)) return false;
      return (!q.gameVersion || labels.includes(q.gameVersion)) && (!q.loader || labels.some(v => LOADERS.has(v.toLowerCase()) && v.toLowerCase() === q.loader!.toLowerCase()));
    })) return false;
  }
  const tags = stringList(p.data.categories).concat(str(p.data.type)).map(x => x.toLowerCase());
  return !q.tags?.length || q.tags.every(t => tags.includes(t.toLowerCase()));
}
export async function searchCurseForgeKeyless(q: DiscoveryQuery, game: GameDef, ctx: Ctx): Promise<ModRecord[]> {
  check(ctx); const text = q.text.trim().slice(0, 1000), direct = locator(text), mr = modrinthRef(text);
  if (!text) return fail("A query or exact project reference is required for limited keyless CurseForge discovery.");
  if (q.platform || (q.classId && /^\d+$/.test(q.classId)) || (q.category && /^\d+$/.test(q.category)))
    return fail("CFWidget does not expose platform or numeric class/category IDs. Use a class/path section or category name, or use authorized CurseForge Core.");
  const sort = (q.providerSort || q.sort || "relevance").replace(/[-_ ]/g, "").toLowerCase();
  if (!["relevance","downloads","totaldownloads","updated","lastupdated","name","author"].includes(sort))
    return fail("That ordering is unavailable without authorized CurseForge Core. Local page sorting supports name, author, last updated or downloads.");
  const gameSlug = projectGameSlug(game);
  const known = direct ? [direct] : bookmarks().map(k => ({ k, s: (!k.includes("/") || k.startsWith(gameSlug + "/")) ? relevance(k, text) : 0 }))
    .filter(x => x.s > 0).sort((a, b) => b.s - a.s || a.k.localeCompare(b.k)).map(x => x.k);
  if (!known.length && !mr && gameSlug === "minecraft" && SEGMENT.test(text) && !RESERVED.has(text.toLowerCase()))
    known.push("minecraft/mc-mods/" + text.toLowerCase());
  const limit = bounded(q.limit, 1, 4, 4), page = bounded(q.page, 1, 10000, 1), start = (page - 1) * limit;
  // A bookmark catalogue is personal, not global. Bound each call to four origin lookups.
  const results: ModRecord[] = [];
  let interruption: ProviderError | null = null;
  if (mr) {
    if (start === 0) { const p = await crossReference(mr, ctx); if (filters(p, q, game)) { const r = asRecord(p); r.extra.crossProviderEvidence = { modrinth: mr, basis: "Reciprocal published project links and matching names." }; results.push(r); } }
  } else {
    for (const key of known.slice(start, start + limit)) {
      try {
        const p = await widget(key, ctx); if (filters(p, q, game)) results.push(asRecord(p));
      } catch (e) {
        if (!(e instanceof ProviderError) || ctx.signal?.aborted || e.kind === "cancelled") throw e;
        if (e.kind === "not_found") continue;
        interruption = e;
        if (e.kind !== "bad_response") break; // respect a service denial or backoff
      }
    }
  }
  if (interruption && !results.length) throw interruption;
  if (!results.length) return fail("No verified matches in this partial keyless scope. CFWidget has no global search. Supply an exact project URL or ID, bookmark a locator, or configure a CurseForge API key.");
  if (sort === "updated" || sort === "lastupdated") results.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  if (sort === "name") results.sort((a,b)=>a.name.localeCompare(b.name));
  if (sort === "author") results.sort((a,b)=>(a.author??"").localeCompare(b.author??""));
  if (sort === "downloads" || sort === "totaldownloads") results.sort((a, b) => (b.downloads ?? -1) - (a.downloads ?? -1));
  return results.map(r => ({ ...r, game: game.key, extra: { ...r.extra, discoveryNote: "Partial keyless discovery: a direct project lookup or up to four personal locator matches verified live. No global catalogue or global sort." + (interruption ? " Some lookups did not complete (" + interruption.kind + ")." : "") } }));
}
