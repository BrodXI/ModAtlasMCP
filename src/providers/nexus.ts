import type { Dependency, ModRecord, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getCredential } from "../credentials.ts";
import { GAMES, type GameDef } from "../games.ts";
import { store } from "../db.ts";
import { getJson } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { loadConfig } from "../config.ts";
import { iso, isoFromUnix, onlyArgs, record, repoLink, saysDiscontinued, type Ctx, type Provider, type ReadArgs } from "./base.ts";

// The keyless GraphQL route was found by reading ModWrench (MIT) and confirmed live; see docs/RESEARCH.md.
const GQL = "https://api.nexusmods.com/v2/graphql";
const APP = { "application-name": "ModAtlas", "application-version": "0.1.0" };
async function gql<T>(query: string, variables: Record<string, unknown>, ttl: number, ctx: Ctx): Promise<T> {
  const r = await getJson<{ data: T | null; errors?: { message: string }[] }>(GQL, { method: "POST", headers: { "content-type": "application/json", ...APP }, body: JSON.stringify({ query, variables }), ttl, ...ctx });
  if (r.errors?.length || !r.data) {
    const m = r.errors?.map((e) => e.message).join("; ") ?? "empty answer";
    throw new ProviderError(/not found/i.test(m) ? "not_found" : "bad_response", `Nexus GraphQL: ${m}`);
  }
  return r.data;
}
const FIELDS = "modId name summary version author uploader{name} createdAt updatedAt downloads endorsements adultContent status fileSize game{id domainName name} modCategory{name} tags{name}";
interface Node { modId: number; name: string; summary: string | null; description?: string; version: string | null; author: string | null; uploader: { name: string } | null; createdAt: string; updatedAt: string; downloads: number; endorsements: number; adultContent: boolean; status: string; fileSize: number | null; game: { id: number; domainName: string; name: string }; modCategory: { name: string } | null; tags: { name: string }[] | null; modRequirements?: { modsRequiringThisMod: { totalCount: number } } | null }
const gameKey = (domain: string): string => GAMES.find((g) => g.ids.nexus === domain)?.key ?? domain;
function toRecord(n: Node, game: GameDef | null): ModRecord {
  const body = n.description ? plain(n.description, 60_000) : null;
  return record({
    provider: "nexus", id: `${n.game.domainName}/${n.modId}`, game: game?.key ?? gameKey(n.game.domainName), name: n.name, author: n.author || n.uploader?.name || null, summary: n.summary ?? "", body,
    url: `https://www.nexusmods.com/${n.game.domainName}/mods/${n.modId}`, sourceUrl: repoLink(n.description), tags: [n.modCategory?.name, ...(n.tags ?? []).map((t) => t.name)].filter((x): x is string => !!x),
    downloads: n.downloads, likes: n.endorsements, dependants: n.modRequirements?.modsRequiringThisMod.totalCount ?? null, createdAt: iso(n.createdAt), updatedAt: iso(n.updatedAt), latestVersion: n.version, nsfw: n.adultContent, size: n.fileSize ? n.fileSize * 1024 : null,
    deprecated: saysDiscontinued(`${n.name} ${n.summary ?? ""}`), extra: { gameId: n.game.id, ...(n.status !== "published" ? { status: n.status } : {}) },
  });
}
const split = (id: string): { domain: string; mod: number } => {
  const m = /^([\w-]+)\/(\d+)$/.exec(id);
  if (!m) throw new ProviderError("not_found", `"${id}" is not a Nexus id; expected domain/number`);
  return { domain: m[1]!, mod: Number(m[2]) };
};
async function gameId(domain: string, ctx: Ctx): Promise<number> {
  const k = `nexus-game:${domain}`;
  const c = store().kv<number>(k);
  if (c) return c;
  const r = await gql<{ game: { id: number } }>("query($d:String){game(domainName:$d){id}}", { d: domain }, 30 * 864e5, ctx);
  store().setKv(k, Number(r.game.id));
  return Number(r.game.id);
}

const SORTS = ["relevance", "endorsements", "downloads", "updatedAt", "createdAt"] as const;
type Sort = (typeof SORTS)[number];
function sortBy(name: string | undefined, fallback: Sort): object[] {
  const s = name ?? fallback;
  if (!(SORTS as readonly string[]).includes(s)) throw new ProviderError("unsupported", `Nexus sorts by ${SORTS.join(", ")}`);
  return [{ [s]: { direction: "DESC" } }];
}
const eq = (value: string): object[] => [{ value, op: "EQUALS" }];

export interface NexusFile { fileId: number; name: string; version: string; category: string; date: number; primary: number; sizeInBytes: string | null; description: string | null; changelogText: string[] | null; totalDownloads: number; uri: string }
async function modFiles(domain: string, mod: number, ctx: Ctx): Promise<NexusFile[]> {
  const r = await gql<{ modFiles: NexusFile[] }>("query($g:ID!,$m:ID!){modFiles(gameId:$g,modId:$m){fileId name version category date primary sizeInBytes description changelogText totalDownloads uri}}", { g: String(await gameId(domain, ctx)), m: String(mod) }, 3600_000, ctx);
  return r.modFiles.filter((f) => f.category !== "REMOVED").sort((a, b) => rank(a.category) - rank(b.category) || b.primary - a.primary || b.date - a.date);
}
interface Req { modId: string; modName: string; notes: string | null; externalRequirement: boolean; url: string }
interface Requirements { nexusRequirements: { nodes: Req[] }; dlcRequirements: { notes: string | null; gameExpansion: { name: string } }[] }
/** Requirements belong to the mod page, not to a file. Null means the site would not say. */
async function requirements(domain: string, mod: number, ctx: Ctx): Promise<Dependency[] | null> {
  const r = await gql<{ mod: { modRequirements: Requirements } }>(
    "query($g:ID!,$m:ID!){mod(gameId:$g,modId:$m){modRequirements{nexusRequirements{nodes{modId modName notes externalRequirement url}} dlcRequirements{notes gameExpansion{name}}}}}", { g: String(await gameId(domain, ctx)), m: String(mod) }, 6 * 3600_000, ctx)
    .catch((e: unknown) => { if (e instanceof ProviderError && e.kind === "bad_response") return null; throw e; });
  if (!r) return null;
  // Optional ones are marked only by their note.
  const mods = r.mod.modRequirements.nexusRequirements.nodes.map((n): Dependency => {
    const d = /nexusmods\.com\/([\w-]+)\/mods\/(\d+)/.exec(n.url);
    return { uid: !n.externalRequirement && n.modId ? `nexus:${d?.[1] ?? domain}/${n.modId}` : null, name: n.modName, kind: /\boptional\b|not required|recommended/i.test(n.notes ?? "") ? "optional" : "required", range: null, ...(n.notes ? { note: plain(n.notes, 200) } : n.externalRequirement && n.url ? { note: n.url } : {}) };
  });
  return [...mods, ...(r.mod.modRequirements.dlcRequirements ?? []).map((d): Dependency => ({ uid: null, name: d.gameExpansion.name, kind: "required", range: null, note: `game expansion${d.notes ? `: ${plain(d.notes, 160)}` : ""}` }))];
}
const changelogOf = (files: readonly NexusFile[]): string | null => {
  const seen = new Set<string>();
  return [...files].sort((a, b) => b.date - a.date).flatMap((f) => (f.changelogText?.length && !seen.has(f.version) && seen.add(f.version) ? [`## ${f.version} (${isoFromUnix(f.date)?.slice(0, 10)})\n${f.changelogText.map((x) => plain(x, 1000)).join("\n")}`] : [])).slice(0, 12).join("\n\n") || null;
};
const collectionUrl = (domain: string, slug: string): string => `https://www.nexusmods.com/games/${domain}/collections/${slug}`;
/** A game by domain, curated name or catalogue name. */
function domainOf(name: string | undefined): string {
  if (!name) throw new ProviderError("unsupported", "pass the game");
  const known = GAMES.find((g) => [g.key, g.name, ...g.aliases].some((a) => a.toLowerCase() === name.toLowerCase()));
  const d = known?.ids.nexus ?? name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!d) throw new ProviderError("not_found", "unknown game");
  return d;
}
async function inspect(op: string, a: ReadArgs, ctx: Ctx): Promise<unknown> {
  const limit = Math.min(a.limit ?? 20, 50), page = a.page ?? 1, offset = (page - 1) * limit;
  const target = (): { domain: string; mod: number } => split((a.locator ?? "").replace(/^nexus:/, "").replace(/^https?:\/\/(?:www\.)?nexusmods\.com\/(?:games\/)?([\w-]+)\/mods\/(\d+).*$/, "$1/$2"));
  const adult = loadConfig().allowNsfw;
  switch (op) {
    case "games": {
      onlyArgs(a, "query", "limit", "page");
      const known = a.query ? GAMES.find((g) => g.ids.nexus && [g.key, g.name, ...g.aliases].some((n) => n.toLowerCase() === a.query!.toLowerCase())) : undefined;
      if (known) {
        const one = await gql<{ game: object }>("query($d:String){game(domainName:$d){id domainName name modCount collectionCount supportsVortex}}", { d: known.ids.nexus }, 864e5, ctx);
        return { total: 1, page: 1, items: [one.game] };
      }
      const r = await gql<{ games: { totalCount: number; nodes: { id: number; domainName: string; name: string; modCount: number; collectionCount: number; supportsVortex: boolean }[] } }>(
        "query($f:GamesSearchFilter,$c:Int,$o:Int){games(filter:$f,count:$c,offset:$o){totalCount nodes{id domainName name modCount collectionCount supportsVortex}}}",
        { f: a.query ? { name: [{ value: a.query, op: "MATCHES" }] } : {}, c: limit, o: offset }, 864e5, ctx);
      return { total: r.games.totalCount, page, items: r.games.nodes };
    }
    case "files": {
      onlyArgs(a, "game", "locator", "limit", "page");
      const { domain, mod } = target();
      const files = await modFiles(domain, mod, ctx);
      return { total: files.length, page, items: files.slice(offset, offset + limit).map((f) => ({ fileId: f.fileId, name: f.name, version: f.version, category: f.category, primary: !!f.primary, uploaded: isoFromUnix(f.date)?.slice(0, 10), size: f.sizeInBytes ? Number(f.sizeInBytes) : null, downloads: f.totalDownloads, description: f.description ? plain(f.description, 300) : undefined, url: `https://www.nexusmods.com/${domain}/mods/${mod}?tab=files&file_id=${f.fileId}` })) };
    }
    case "requirements": {
      onlyArgs(a, "game", "locator");
      const { domain, mod } = target();
      const list = await requirements(domain, mod, ctx);
      return { source: "the mod page's requirement list (not per file)", status: list ? "read" : "unavailable", items: list ?? [] };
    }
    case "file_dependencies": {
      onlyArgs(a, "game", "locator");
      const key = getCredential("nexus");
      if (!key) throw new ProviderError("auth", "per-file dependencies need a personal Nexus API key (mod-atlas setup); use requirements for the page's own list");
      const m = /^(?:nexus:)?([\w-]+)\/(\d+)$/.exec(a.locator ?? "");
      if (!m) throw new ProviderError("unsupported", "pass locator as domain/fileId, using a fileId from the files operation");
      const o = { headers: { apikey: key, ...APP }, ttl: 3600_000, vary: "key", ...ctx };
      const file = await getJson<{ data: { id: string } }>(`https://api.nexusmods.com/v3/games/${m[1]}/mod-file-versions/${m[2]}`, o);
      return getJson<unknown>(`https://api.nexusmods.com/v3/mod-file-versions/${encodeURIComponent(file.data.id)}/dependencies`, o);
    }
    case "collections": {
      onlyArgs(a, "game", "query", "limit", "page", "providerSort", "gameVersion");
      const domain = domainOf(a.game);
      const sort = a.providerSort ?? "endorsements";
      if (!["endorsements", "downloads", "updatedAt", "createdAt", "rating"].includes(sort)) throw new ProviderError("unsupported", "providerSort is endorsements, downloads, updatedAt, createdAt or rating");
      const r = await gql<{ collectionsV2: { totalCount: number; nodes: { slug: string; name: string; summary: string; endorsements: number; totalDownloads: number; overallRating: string; updatedAt: string; latestPublishedRevision: { revisionNumber: number; modCount: number; adultContent: boolean; gameVersions: { reference: string }[] } | null }[] } }>(
        "query($f:CollectionsSearchFilter,$s:[CollectionsSearchSort!],$c:Int,$o:Int){collectionsV2(filter:$f,sort:$s,count:$c,offset:$o){totalCount nodes{slug name summary endorsements totalDownloads overallRating updatedAt latestPublishedRevision{revisionNumber modCount adultContent gameVersions{reference}}}}}",
        { f: { gameDomain: eq(domain), ...(adult ? {} : { adultContent: [{ value: false, op: "EQUALS" }] }), ...(a.query ? { generalSearch: [{ value: a.query, op: "WILDCARD" }] } : {}), ...(a.gameVersion ? { gameVersion: eq(a.gameVersion) } : {}) }, s: [{ [sort]: { direction: "DESC" } }], c: limit, o: offset }, 1800_000, ctx);
      return { total: r.collectionsV2.totalCount, page, items: r.collectionsV2.nodes.map((c) => ({ slug: c.slug, name: c.name, summary: plain(c.summary, 240), endorsements: c.endorsements, downloads: c.totalDownloads, rating: Number(c.overallRating) || null, updated: c.updatedAt?.slice(0, 10), revision: c.latestPublishedRevision?.revisionNumber, mods: c.latestPublishedRevision?.modCount, gameVersions: c.latestPublishedRevision?.gameVersions.map((v) => v.reference), url: collectionUrl(domain, c.slug) })) };
    }
    case "collection": {
      onlyArgs(a, "game", "locator", "limit", "page");
      const linked = /nexusmods\.com\/(?:games\/)?([\w-]+)\/collections\/([\w-]+)/.exec(a.locator ?? "");
      const domain = linked?.[1] ?? domainOf(a.game), slug = linked?.[2] ?? a.locator;
      if (!slug || !/^[\w-]+$/.test(slug)) throw new ProviderError("unsupported", "pass the collection slug or link as locator");
      const r = await gql<{ collectionRevision: { revisionNumber: number; modCount: number; totalSize: string; gameVersions: { reference: string }[]; collection: { name: string; summary: string }; externalResources: { name: string; resourceUrl: string; optional: boolean }[]; modFiles: { optional: boolean; fileId: number; file: { name: string; version: string; category: string; sizeInBytes: string | null; mod: { modId: number; name: string; game: { domainName: string } } } | null }[] } }>(
        "query($s:String,$d:String,$a:Boolean){collectionRevision(slug:$s,domainName:$d,viewAdultContent:$a){revisionNumber modCount totalSize gameVersions{reference} collection{name summary} externalResources{name resourceUrl optional} modFiles{optional fileId file{name version category sizeInBytes mod{modId name game{domainName}}}}}}",
        { s: slug, d: domain, a: adult }, 1800_000, ctx);
      const c = r.collectionRevision;
      const files = [...c.modFiles].sort((x, y) => Number(x.optional) - Number(y.optional));
      return {
        name: c.collection.name, summary: plain(c.collection.summary, 300), revision: c.revisionNumber, gameVersions: c.gameVersions.map((v) => v.reference), mods: c.modCount, totalBytes: c.totalSize, url: collectionUrl(domain, slug),
        counts: { required: files.filter((f) => !f.optional).length, optional: files.filter((f) => f.optional).length, unavailable: files.filter((f) => !f.file).length, archivedFiles: files.filter((f) => /ARCHIVED|REMOVED|OLD/.test(f.file?.category ?? "")).length, external: c.externalResources.length },
        external: c.externalResources.slice(0, 20), page,
        items: files.slice(offset, offset + limit).map((f) => ({ uid: f.file ? `nexus:${f.file.mod.game.domainName}/${f.file.mod.modId}` : null, mod: f.file?.mod.name ?? "no longer available", file: f.file?.name, fileId: f.fileId, version: f.file?.version, category: f.file?.category, optional: f.optional })),
      };
    }
  }
  throw new ProviderError("unsupported", `unknown operation ${op}`);
}

export const nexus: Provider = {
  id: "nexus", label: "Nexus Mods", auth: "optional", credential: "nexus",
  coverage: "Search, details, files, changelogs, requirements and collections work without a key through the public GraphQL API. Per-file dependencies need a personal key. Downloads always happen on the Nexus site.",
  filters: ["category", "tags", "providerSort"],
  operations: {
    games: "find a game's Nexus domain (query)", files: "main, update, optional, miscellaneous, old and archived files (locator domain/modId)", requirements: "required mods and game expansions (locator)",
    file_dependencies: "one file's own dependencies, needs an API key (locator domain/fileId)", collections: "browse collections (game, query, gameVersion, providerSort)", collection: "a collection's mod files (locator slug or link, game, page)",
  },
  inspect,
  async search(q, game, ctx) {
    const filter = (extra: object): object => ({ gameDomainName: eq(game.ids.nexus!), status: eq("published"), ...(q.category ? { categoryName: eq(q.category) } : {}), ...(q.tags?.length ? { tag: q.tags.flatMap(eq) } : {}), ...extra });
    const sort = sortBy(q.providerSort, q.sort === "updated" ? "updatedAt" : q.sort === "downloads" ? "downloads" : "relevance");
    const count = Math.min(q.limit, 50);
    // Names and descriptions are separate filters on Nexus; one round trip asks both. A name lookup also asks for the
    // letters anywhere in a title: word search cannot see "SKSE" in "Skyrim Script Extender (SKSE64)".
    const r = await gql<{ a: { nodes: Node[] }; b: { nodes: Node[] }; c?: { nodes: Node[] } }>(
      `query($a:ModsFilter,$b:ModsFilter,${q.nameContains ? "$n:ModsFilter," : ""}$s:[ModsSort!],$c:Int,$o:Int){${q.nameContains ? `c:mods(filter:$n,sort:$s,count:$c,offset:$o){nodes{${FIELDS}}} ` : ""}a:mods(filter:$a,sort:$s,count:$c,offset:$o){nodes{${FIELDS}}} b:mods(filter:$b,sort:$s,count:$c,offset:$o){nodes{${FIELDS}}}}`,
      { a: filter({ nameStemmed: [{ value: q.text, op: "MATCHES" }] }), b: filter({ description: [{ value: q.text, op: "MATCHES" }] }), ...(q.nameContains ? { n: filter({ name: [{ value: q.text, op: "WILDCARD" }] }) } : {}), s: sort, c: count, o: ((q.page ?? 1) - 1) * count }, 1800_000, ctx);
    const seen = new Set<number>();
    return [...r.a.nodes, ...r.b.nodes, ...(r.c?.nodes ?? [])].filter((n) => !seen.has(n.modId) && seen.add(n.modId)).map((n) => toRecord(n, game));
  },
  async get(id, ctx) {
    const { domain, mod } = split(id);
    const r = await gql<{ mods: { nodes: Node[] } }>(`query($f:ModsFilter){mods(filter:$f,count:1){nodes{${FIELDS} description modRequirements{modsRequiringThisMod{totalCount}}}}}`,
      { f: { gameId: [{ value: String(await gameId(domain, ctx)), op: "EQUALS" }], modId: [{ value: String(mod), op: "EQUALS" }] } }, 6 * 3600_000, ctx);
    const n = r.mods.nodes[0];
    if (!n) throw new ProviderError("not_found", "no such Nexus mod");
    return toRecord(n, null);
  },
  async versions(id, ctx) {
    const { domain, mod } = split(id);
    const [files, deps] = await Promise.all([modFiles(domain, mod, ctx), requirements(domain, mod, ctx)]);
    return files.map((f): VersionRecord => ({
      id: String(f.fileId), version: f.version || "?", publishedAt: isoFromUnix(f.date), channel: f.category === "MAIN" || f.category === "UPDATE" ? "release" : "unknown", gameVersions: [], loaders: [], dependencies: deps ?? [], downloads: f.totalDownloads ?? null,
      changelog: f.changelogText?.length ? plain(f.changelogText.join("\n"), 4000) : null, ...(deps ? {} : { unread: true }),
      files: [{ filename: f.name, url: `https://www.nexusmods.com/${domain}/mods/${mod}?tab=files&file_id=${f.fileId}`, size: f.sizeInBytes ? Number(f.sizeInBytes) : null, hashes: {}, primary: f.category === "MAIN" }],
    }));
  },
  async changelog(id, ctx) {
    const { domain, mod } = split(id);
    const notes = changelogOf(await modFiles(domain, mod, ctx));
    const key = getCredential("nexus");
    // The page's own changelog is richer than the per-file notes, but only a key can read it.
    if (!key) return notes;
    const r = await getJson<Record<string, string[]>>(`https://api.nexusmods.com/v1/games/${domain}/mods/${mod}/changelogs.json`, { headers: { apikey: key, ...APP }, ttl: 864e5, vary: "key", ...ctx });
    return Object.entries(r).reverse().slice(0, 12).map(([v, l]) => `## ${v}\n${l.map((x) => plain(x, 1000)).join("\n")}`).join("\n\n") || notes;
  },
};
const rank = (c: string): number => ({ MAIN: 0, UPDATE: 1, OPTIONAL: 2, MISCELLANEOUS: 3, OLD_VERSION: 4 })[c] ?? 5;
