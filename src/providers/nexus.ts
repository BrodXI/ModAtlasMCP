import type { Dependency, ModRecord, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getCredential } from "../credentials.ts";
import { GAMES, type GameDef } from "../games.ts";
import { store } from "../db.ts";
import { getJson } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { iso, isoFromUnix, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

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
interface Node { modId: number; name: string; summary: string | null; description?: string; version: string | null; author: string | null; uploader: { name: string } | null; createdAt: string; updatedAt: string; downloads: number; endorsements: number; adultContent: boolean; status: string; fileSize: number | null; game: { id: number; domainName: string; name: string }; modCategory: { name: string } | null; tags: { name: string }[] | null }
const gameKey = (domain: string): string => GAMES.find((g) => g.ids.nexus === domain)?.key ?? domain;
function toRecord(n: Node, game: GameDef | null): ModRecord {
  const body = n.description ? plain(n.description, 60_000) : null;
  return record({
    provider: "nexus", id: `${n.game.domainName}/${n.modId}`, game: game?.key ?? gameKey(n.game.domainName), name: n.name, author: n.author || n.uploader?.name || null, summary: n.summary ?? "", body,
    url: `https://www.nexusmods.com/${n.game.domainName}/mods/${n.modId}`, sourceUrl: repoLink(n.description), tags: [n.modCategory?.name, ...(n.tags ?? []).map((t) => t.name)].filter((x): x is string => !!x),
    downloads: n.downloads, likes: n.endorsements, createdAt: iso(n.createdAt), updatedAt: iso(n.updatedAt), latestVersion: n.version, nsfw: n.adultContent, size: n.fileSize ? n.fileSize * 1024 : null,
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

export const nexus: Provider = {
  id: "nexus", label: "Nexus Mods", auth: "optional", credential: "nexus",
  coverage: "Search, details, file lists and requirements work without a key through the public GraphQL API. Downloads always happen on the Nexus site; changelogs need a personal API key.",
  async search(q, game, ctx) {
    const filter = (extra: object): object => ({ gameDomainName: [{ value: game.ids.nexus, op: "EQUALS" }], status: [{ value: "published", op: "EQUALS" }], ...extra });
    const sort = q.sort === "updated" ? [{ updatedAt: { direction: "DESC" } }] : q.sort === "downloads" ? [{ downloads: { direction: "DESC" } }] : [{ relevance: { direction: "DESC" } }];
    const count = Math.min(q.limit, 50);
    // Names and descriptions are separate filters on Nexus; one round trip asks both.
    const r = await gql<{ a: { nodes: Node[] }; b: { nodes: Node[] } }>(
      `query($a:ModsFilter,$b:ModsFilter,$s:[ModsSort!],$c:Int,$o:Int){a:mods(filter:$a,sort:$s,count:$c,offset:$o){nodes{${FIELDS}}} b:mods(filter:$b,sort:$s,count:$c,offset:$o){nodes{${FIELDS}}}}`,
      { a: filter({ nameStemmed: [{ value: q.text, op: "MATCHES" }] }), b: filter({ description: [{ value: q.text, op: "MATCHES" }] }), s: sort, c: count, o: ((q.page ?? 1) - 1) * count }, 1800_000, ctx);
    const seen = new Set<number>();
    return [...r.a.nodes, ...r.b.nodes].filter((n) => !seen.has(n.modId) && seen.add(n.modId)).map((n) => toRecord(n, game));
  },
  async get(id, ctx) {
    const { domain, mod } = split(id);
    const r = await gql<{ mods: { nodes: Node[] } }>(`query($f:ModsFilter){mods(filter:$f,count:1){nodes{${FIELDS} description}}}`,
      { f: { gameId: [{ value: String(await gameId(domain, ctx)), op: "EQUALS" }], modId: [{ value: String(mod), op: "EQUALS" }] } }, 6 * 3600_000, ctx);
    const n = r.mods.nodes[0];
    if (!n) throw new ProviderError("not_found", "no such Nexus mod");
    return toRecord(n, null);
  },
  async versions(id, ctx) {
    const { domain, mod } = split(id);
    const gid = await gameId(domain, ctx);
    interface F { fileId: number; name: string; version: string; category: string; date: number; sizeInBytes: string | null }
    interface Req { modId: string; modName: string; notes: string | null; externalRequirement: boolean; url: string }
    const files = await gql<{ modFiles: F[] }>("query($g:ID!,$m:ID!){modFiles(gameId:$g,modId:$m){fileId name version category date sizeInBytes}}", { g: String(gid), m: String(mod) }, 3600_000, ctx);
    const req = await gql<{ mod: { modRequirements: { nexusRequirements: { nodes: Req[] } } } }>(
      "query($g:ID!,$m:ID!){mod(gameId:$g,modId:$m){modRequirements{nexusRequirements{nodes{modId modName notes externalRequirement url}}}}}", { g: String(gid), m: String(mod) }, 6 * 3600_000, ctx)
      .catch((e: unknown) => { if (e instanceof ProviderError && e.kind === "bad_response") return null; throw e; });
    // Nexus records requirements per mod page, not per file, and mixes in optional ones marked only by their note.
    const deps: Dependency[] = (req?.mod.modRequirements.nexusRequirements.nodes ?? []).map((n) => {
      const d = /nexusmods\.com\/([\w-]+)\/mods\/(\d+)/.exec(n.url);
      return { uid: !n.externalRequirement && n.modId ? `nexus:${d?.[1] ?? domain}/${n.modId}` : null, name: n.modName, kind: /\boptional\b|not required|recommended/i.test(n.notes ?? "") ? "optional" : "required", range: null, ...(n.notes ? { note: plain(n.notes, 200) } : {}) };
    });
    return files.modFiles.filter((f) => f.category !== "REMOVED").sort((a, b) => rank(a.category) - rank(b.category) || b.date - a.date).map((f): VersionRecord => ({
      id: String(f.fileId), version: f.version || "?", publishedAt: isoFromUnix(f.date), channel: f.category === "MAIN" || f.category === "UPDATE" ? "release" : "unknown", gameVersions: [], loaders: [], dependencies: deps, downloads: null, changelog: null,
      files: [{ filename: f.name, url: `https://www.nexusmods.com/${domain}/mods/${mod}?tab=files&file_id=${f.fileId}`, size: f.sizeInBytes ? Number(f.sizeInBytes) : null, hashes: {}, primary: f.category === "MAIN" }],
    }));
  },
  async changelog(id, ctx) {
    const key = getCredential("nexus");
    if (!key) throw new ProviderError("auth", "Nexus changelogs need a personal API key");
    const { domain, mod } = split(id);
    const r = await getJson<Record<string, string[]>>(`https://api.nexusmods.com/v1/games/${domain}/mods/${mod}/changelogs.json`, { headers: { apikey: key, ...APP }, ttl: 864e5, vary: "key", ...ctx });
    return Object.entries(r).reverse().slice(0, 12).map(([v, l]) => `## ${v}\n${l.map((x) => plain(x, 1000)).join("\n")}`).join("\n\n") || null;
  },
};
const rank = (c: string): number => ({ MAIN: 0, UPDATE: 1, OPTIONAL: 2, MISCELLANEOUS: 3, OLD_VERSION: 4 })[c] ?? 5;
