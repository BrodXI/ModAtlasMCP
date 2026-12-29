import type { Dependency, ModRecord, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getCredential } from "../credentials.ts";
import { GAMES } from "../games.ts";
import { store } from "../db.ts";
import { getJson, getText, qs } from "../util/http.ts";
import { mapPool, uniq } from "../util/pool.ts";
import { plain } from "../util/text.ts";
import { isoFromUnix, onlyArgs, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";
import { browseData, browseIds, changelogPage, isEmptyItemPage, itemPage, workshopId, type ItemPage } from "./steam-pages.ts";
export { browseIds, requiredItems, workshopId } from "./steam-pages.ts";

interface Item { publishedfileid: string; result: number; file_type?: number; creator_app_id?: number; consumer_app_id?: number; consumer_appid?: number; creator: string; title: string; description?: string; file_description?: string; time_created: number; time_updated: number; subscriptions: number; favorited: number; lifetime_subscriptions: number; views: number; file_size: string | number; banned: number | boolean; tags?: { tag: string }[]; vote_data?: { score: number; votes_up: number; votes_down: number }; num_children?: number; children?: { publishedfileid: string; file_type?: number }[]; maybe_inappropriate_sex?: boolean }

const API = "https://api.steampowered.com", HOUR = 3600_000;
/** EWorkshopFileType: 0 is an item, 2 a collection. */
const COLLECTION = 2;
/** Collections are usually created through this app id, though not always. */
const WORKSHOP_APP = 766;
/** Steam answers the same for all of these, so the text does not pick one. */
export const UNAVAILABLE = "not publicly available on the Workshop (deleted, private or never existed)";
const itemUrl = (id: string): string => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;

/** Bounded memory of recent answers, so resolving a large collection does not repeat requests. */
class Recent<T> {
  #m = new Map<string, { at: number; v: T }>();
  #max: number; #ttl: number;
  constructor(max: number, ttl: number) { this.#max = max; this.#ttl = ttl; }
  get(k: string): T | undefined { const e = this.#m.get(k); return e && Date.now() - e.at < this.#ttl ? e.v : undefined; }
  set(k: string, v: T): void { this.#m.delete(k); this.#m.set(k, { at: Date.now(), v }); if (this.#m.size > this.#max) this.#m.delete(this.#m.keys().next().value!); }
  clear(): void { this.#m.clear(); }
}
const names = new Recent<string>(5000, 24 * HOUR), items = new Recent<ModRecord>(1500, HOUR / 4), gone = new Recent<string>(2000, HOUR / 4);
/** Test hook. */
export function resetSteam(): void { names.clear(); items.clear(); gone.clear(); }

/** Project Zomboid authors put "Mod ID: x" in the description; servers need it next to the Workshop id. */
export function zomboidIds(desc: string): { modIds: string[]; maps: string[] } {
  const all = (re: RegExp): string[] => [...new Set([...desc.matchAll(re)].map((m) => m[1]!.trim().replace(/^\\/, "")).filter((s) => s.length > 0 && s.length < 90))];
  return { modIds: all(/^\s*mod\s*id\s*:\s*([^\r\n]+?)\s*$/gim), maps: all(/^\s*map\s*folder\s*:\s*([^\r\n]+?)\s*$/gim) };
}

export type Role = "collection" | "framework" | "extension" | "map" | "weapon" | "npc" | "vehicle" | "gamemode" | "tool" | "asset";
const PATCH = /\b(fix(es|ed)?|patch(es)?|compat\w*|extensions?|expansion|add-?ons?|extras?|tweaks?|overrides?)\b/i;
/** What an item is, judged only by its author's tags and title and by Steam's list of required items. Null when those do not say. */
export function workshopRole(i: { name: string; tags: readonly string[]; desc: string; requires: number | null; collection?: boolean }): { role: Role; basis: string } | null {
  const tag = (re: RegExp): string | undefined => i.tags.find((t) => re.test(t));
  const by = (role: Role, t: string): { role: Role; basis: string } => ({ role, basis: `tagged "${t}"` });
  if (i.collection) return { role: "collection", basis: "Workshop collection" };
  const lib = tag(/^(framework|library|api)$/i), map = tag(/^maps?$/i), patch = PATCH.test(i.name);
  if (lib) return by("framework", lib);
  if (!map && !patch) {
    if (/\b(weapons?|sweps?|guns?|npcs?|snpc|nextbot|vehicles?|entity|ai) base\b|[([]base[)\]]|\b(framework|library)\b/i.test(i.name)) return { role: "framework", basis: "title" };
    if (/^\S+(?: \S+)? base$|^\w+base$/i.test(i.name) && /\b(base|framework)\b[^.\n]{0,60}\b(for|add-?ons?|weapons?|sweps?|s?npcs?|nextbots?|developers?|modders?)\b/i.test(i.desc.slice(0, 2000))) return { role: "framework", basis: "title and description" };
  }
  if (map) return by("map", map);
  const needs = i.requires ? `requires ${i.requires} other Workshop item${i.requires > 1 ? "s" : ""}` : null;
  if (patch && needs) return { role: "extension", basis: `${needs}; title` };
  for (const [role, re] of [["npc", /^npcs?$/i], ["weapon", /^weapons?$/i], ["vehicle", /^vehicles?$/i], ["gamemode", /^gamemode$/i], ["asset", /^(models?|textures?|sounds?)$/i], ["tool", /^tools?$/i]] as const) { const t = tag(re); if (t) return by(role, t); }
  return needs ? { role: "extension", basis: needs } : null;
}
/** Adds the number of required items once it is known, and what follows from it. */
function withRequires(m: ModRecord, requires: number | null): ModRecord {
  const role = workshopRole({ name: m.name, tags: m.tags, desc: m.body ?? m.summary, requires, collection: !!m.extra.isCollection });
  if (requires !== null) m.extra.requires = requires;
  if (role) { m.extra.role = role.role; m.extra.roleBasis = role.basis; }
  return m;
}
function build(id: string, app: string, name: string, desc: string, tags: string[], x: Partial<ModRecord>): ModRecord {
  const z = app === "108600" ? zomboidIds(desc) : null;
  const game = GAMES.find((g) => g.ids.steam === app)?.key ?? (app ? `steam-${app}` : null);
  return record({
    provider: "steam", id, game, name, url: itemUrl(id), summary: desc.slice(0, 500), body: desc || null, sourceUrl: repoLink(desc), tags,
    gameVersions: tags.flatMap((t) => /^build\s*(\d+)/i.exec(t)?.[1] ?? []), ...x,
    extra: { ...x.extra, ...(z?.modIds.length ? { modIds: z.modIds } : {}), ...(z?.maps.length ? { maps: z.maps } : {}) },
  });
}
function toRecord(i: Item): ModRecord {
  const desc = plain(i.description ?? i.file_description ?? "", 40_000);
  const collection = i.file_type === COLLECTION || i.creator_app_id === WORKSHOP_APP;
  const m = build(i.publishedfileid, String(i.consumer_app_id ?? i.consumer_appid ?? ""), i.title, desc, (i.tags ?? []).map((t) => t.tag), {
    author: names.get(i.creator) ?? null, likes: i.favorited ?? null, rating: i.vote_data ? i.vote_data.score : null,
    // Collections are followed, not subscribed to; Steam's zero there is not a count.
    downloads: collection ? null : i.lifetime_subscriptions ?? i.subscriptions ?? null, ...(collection ? { kind: "modpack" as const } : {}),
    createdAt: isoFromUnix(i.time_created), updatedAt: isoFromUnix(i.time_updated), size: Number(i.file_size) || null, nsfw: !!i.maybe_inappropriate_sex,
    deprecated: !!i.banned || saysDiscontinued(`${i.title} ${desc.slice(0, 600)}`),
    extra: { creator: i.creator, ...(collection ? { isCollection: true } : { subscribers: i.subscriptions }), views: i.views, ...(i.vote_data ? { ratings: i.vote_data.votes_up + i.vote_data.votes_down } : {}), ...(i.children && !collection ? { children: i.children.map((c) => c.publishedfileid) } : {}) },
  });
  return withRequires(m, collection ? null : i.children ? i.children.length : i.num_children ?? null);
}
/** For items Valve's keyless API withholds although their page is public. Lifetime subscribers and exact size are not on the page. */
function fromPage(id: string, p: ItemPage): ModRecord {
  if (p.owner) names.set(p.owner.id, p.owner.name);
  const m = build(id, p.app ?? "", p.title, p.description, p.tags, {
    author: p.owner?.name ?? null, likes: p.favorites, createdAt: p.createdAt, updatedAt: p.updatedAt, deprecated: saysDiscontinued(`${p.title} ${p.description.slice(0, 600)}`), ...(p.children ? { kind: "modpack" as const } : {}),
    extra: { ...(p.owner ? { creator: p.owner.id } : {}), ...(p.children ? { isCollection: true } : { subscribers: p.subscribers }), views: p.visitors, pageOnly: true, ...pageStats(p) },
  });
  return withRequires(m, p.children ? null : p.required.length);
}
const pageStats = (p: ItemPage): Record<string, unknown> => ({ ...(p.stars !== null ? { stars: p.stars } : {}), ...(p.ratings !== null ? { ratings: p.ratings } : {}), ...(p.creators.length > 1 ? { contributors: p.creators.map((c) => c.name) } : {}) });

/** An item's public page. Null means Steam shows nothing there; a real failure throws. */
async function readPage(id: string, ctx: Ctx): Promise<ItemPage | null> {
  // Steam sends HTTP 500 for a removed or private item. That is an answer, not an outage.
  const { text } = await getText(itemUrl(id), { ttl: 6 * HOUR, answerStatus: 500, ...ctx });
  const p = itemPage(text);
  if (p) for (const c of [...p.creators, ...(p.children ?? []).flatMap((k) => (k.authorId && k.author ? [{ id: k.authorId, name: k.author }] : []))]) names.set(c.id, c.name);
  if (p || isEmptyItemPage(text)) return p;
  if (/<title>Steam Community/.test(text)) return null;
  throw new ProviderError("down", "Steam did not return the item page");
}

async function apiItems(ids: string[], ctx: Ctx): Promise<Item[]> {
  const key = getCredential("steam");
  if (key) {
    try {
      const args = Object.fromEntries(ids.map((id, n) => [`publishedfileids[${n}]`, id]));
      return (await getJson<{ response: { publishedfiledetails?: Item[] } }>(`${API}/IPublishedFileService/GetDetails/v1/?${qs({ includetags: "true", includechildren: "true", includevotes: "true", ...args })}`, { headers: { "x-webapi-key": key }, vary: "key", ttl: 3 * HOUR, ...ctx })).response.publishedfiledetails ?? [];
    } catch (e) { if (!(e instanceof ProviderError) || !/^(auth|bad_response|not_found)$/.test(e.kind)) throw e; }
  }
  const body = `itemcount=${ids.length}&` + ids.map((id, n) => `publishedfileids%5B${n}%5D=${id}`).join("&");
  return (await getJson<{ response: { publishedfiledetails?: Item[] } }>(`${API}/ISteamRemoteStorage/GetPublishedFileDetails/v1/`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, ttl: 3 * HOUR, ...ctx })).response.publishedfiledetails ?? [];
}
export interface Lookup {
  items: Map<string, ModRecord>;
  /** "unavailable": Steam shows nothing publicly. "unread": it could not be checked this time. */
  missing: Map<string, { state: "unavailable" | "unread"; reason: string }>;
}
const PAGE_CHECKS = 60;
/** Looks up any number of items. Every id asked for ends up in `items` or in `missing`. */
export async function workshopLookup(ids: string[], ctx: Ctx): Promise<Lookup> {
  const out: Lookup = { items: new Map(), missing: new Map() };
  const ask: string[] = [], refused: string[] = [];
  for (const id of uniq(ids)) {
    const m = items.get(id), g = gone.get(id);
    if (m) out.items.set(id, { ...m, author: m.author ?? names.get(String(m.extra.creator)) ?? null, extra: { ...m.extra } });
    else if (g) out.missing.set(id, { state: "unavailable", reason: g });
    else ask.push(id);
  }
  const keep = (m: ModRecord): void => { items.set(m.id, m); out.items.set(m.id, { ...m, extra: { ...m.extra } }); };
  for (let i = 0; i < ask.length; i += 100) {
    const part = ask.slice(i, i + 100);
    const got = new Map((await apiItems(part, ctx)).map((x) => [x.publishedfileid, x]));
    for (const id of part) { const x = got.get(id); if (x?.result === 1 && x.title) keep(toRecord(x)); else refused.push(id); }
  }
  // The API answers "not found" for some items whose page is public, so the page has the last word.
  await mapPool(refused, 3, async (id) => {
    if (refused.indexOf(id) >= PAGE_CHECKS) { out.missing.set(id, { state: "unread", reason: `Valve's API does not return it; only the first ${PAGE_CHECKS} such pages are checked at once` }); return; }
    try {
      const p = await readPage(id, ctx);
      if (p) keep(fromPage(id, p)); else { gone.set(id, UNAVAILABLE); out.missing.set(id, { state: "unavailable", reason: UNAVAILABLE }); }
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      out.missing.set(id, { state: "unread", reason: `could not be checked: ${(e as Error).message}` });
    }
  }, ctx.signal);
  return out;
}
/** Public items among `ids`, in the order asked for. */
export async function workshopItems(ids: string[], ctx: Ctx): Promise<ModRecord[]> {
  const r = await workshopLookup(ids, ctx);
  return uniq(ids).flatMap((id) => r.items.get(id) ?? []);
}
/** Fills in display names that no page has shown yet: in one request with a key, otherwise from the first few public profiles. */
async function nameAuthors(mods: ModRecord[], ctx: Ctx, profiles: number): Promise<ModRecord[]> {
  const unknown = uniq(mods.filter((m) => !m.author && m.extra.creator).map((m) => String(m.extra.creator))).filter((id) => !names.get(id));
  const key = getCredential("steam");
  if (unknown.length && key) {
    for (let i = 0; i < unknown.length; i += 100) await getJson<{ response: { players: { steamid: string; personaname: string }[] } }>(`${API}/ISteamUser/GetPlayerSummaries/v2/?${qs({ steamids: unknown.slice(i, i + 100).join(",") })}`, { headers: { "x-webapi-key": key }, vary: "key", ttl: 24 * HOUR, retries: 0, ...ctx }).then((r) => r.response.players.forEach((p) => names.set(p.steamid, p.personaname)), () => undefined);
  }
  await mapPool(unknown.filter((id) => !names.get(id)).slice(0, profiles), 3, async (id) => {
    await getText(`https://steamcommunity.com/profiles/${id}?xml=1`, { ttl: 24 * HOUR, retries: 0, timeout: 6000, ...ctx }).then(({ text }) => { const n = plain(/<steamID><!\[CDATA\[([\s\S]*?)\]\]>/.exec(text)?.[1] ?? "", 200).trim(); if (n) names.set(id, n); }, () => undefined);
  });
  for (const m of mods) m.author ??= names.get(String(m.extra.creator)) ?? null;
  return mods;
}

interface ApiCollection { publishedfileid: string; result: number; children?: { publishedfileid: string; sortorder: number; filetype: number }[] }
async function apiCollections(ids: string[], ctx: Ctx): Promise<Map<string, ApiCollection>> {
  const out = new Map<string, ApiCollection>();
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    const body = `collectioncount=${part.length}&` + part.map((id, n) => `publishedfileids%5B${n}%5D=${id}`).join("&");
    const r = await getJson<{ response: { collectiondetails?: ApiCollection[] } }>(`${API}/ISteamRemoteStorage/GetCollectionDetails/v1/`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, ttl: HOUR, ...ctx });
    for (const c of r.response.collectiondetails ?? []) if (c.result === 1) out.set(c.publishedfileid, c);
  }
  return out;
}
export interface Expanded {
  id: string; name: string; author: string | null; game: string | null; url: string;
  /** Every distinct item, in collection order, with the collection it was first found in. */
  items: { mod: ModRecord; via: string }[];
  /** The collection itself and every collection linked from it. */
  collections: { id: string; name: string; parent: string | null; items: number }[];
  missing: { id: string; name: string | null; via: string; state: "unavailable" | "unread"; reason: string }[];
  /** Items or collections listed again elsewhere, counted once. */
  repeats: number;
  /** Collections that link back to one they are part of. */
  cycles: string[][];
  notes: string[];
}
/** Opens a collection and everything linked from it. Nothing is left out silently: gaps are in `missing` or `notes`. */
export async function expandCollection(ref: string, ctx: Ctx, o: { maxItems?: number; maxCollections?: number; maxDepth?: number } = {}): Promise<Expanded> {
  const root = workshopId(ref);
  if (!root) throw new ProviderError("not_found", `"${ref.slice(0, 100)}" is not a Workshop link or id`);
  const maxItems = o.maxItems ?? 2000, maxCollections = o.maxCollections ?? 60, maxDepth = o.maxDepth ?? 10;
  const parent = new Map<string, string | null>([[root, null]]), labels = new Map<string, string>(), counts = new Map<string, number>();
  const found = new Map<string, string>(), credited = new Map<string, string>(), notes: string[] = [], cycles: string[][] = [], missing: Expanded["missing"] = [];
  let repeats = 0, cutItems = 0, cutCollections = 0, top: ItemPage | null = null;
  const chain = (id: string): string[] => { const c = [id]; for (let p = parent.get(id); p; p = parent.get(p)) c.unshift(p); return c; };
  for (let level = [root], depth = 0; level.length; depth++) {
    const api = await apiCollections(level, ctx);
    // The page adds names and authors for every child, and is the only source for collections the API withholds.
    const pages = await mapPool(level, 3, (id) => readPage(id, ctx).catch((e: Error) => { if (ctx.signal?.aborted) throw e; return e; }), ctx.signal);
    const next: string[] = [];
    level.forEach((id, n) => {
      const raw = pages[n]!, page = raw instanceof Error ? null : raw, listed = api.get(id);
      if (id === root) top = page;
      if (page) labels.set(id, page.title);
      if (!listed && !page?.children) {
        if (id === root) {
          if (raw instanceof Error) throw raw;
          throw page ? new ProviderError("unsupported", `${page.title} is a single Workshop item, not a collection`) : new ProviderError("not_found", `collection ${id} is ${UNAVAILABLE}`);
        }
        missing.push({ id, name: labels.get(id) ?? null, via: parent.get(id)!, ...(raw instanceof Error ? { state: "unread", reason: `could not be checked: ${raw.message}` } : { state: "unavailable", reason: UNAVAILABLE }) });
        return;
      }
      const kids = (listed?.children ?? []).toSorted((a, b) => a.sortorder - b.sortorder).map((c) => ({ id: c.publishedfileid, collection: c.filetype === COLLECTION }));
      const seen = new Set(kids.map((k) => k.id));
      for (const c of page?.children ?? []) {
        if (c.name) labels.set(c.id, c.name);
        if (c.author) credited.set(c.id, c.author);
        if (!seen.has(c.id)) { seen.add(c.id); kids.push({ id: c.id, collection: c.collection }); }
      }
      counts.set(id, kids.filter((k) => !k.collection).length);
      const shown = page?.children?.filter((c) => !c.collection).length ?? 0;
      if (!listed && page?.listed && page.listed !== shown) notes.push(`${page.title}: Steam counts ${page.listed} items but ${shown} could be read`);
      for (const k of kids) {
        if (k.collection) {
          if (parent.has(k.id)) { const up = chain(id); if (up.includes(k.id)) cycles.push([...up.slice(up.indexOf(k.id)), k.id]); else repeats++; }
          else if (parent.size >= maxCollections || depth + 1 >= maxDepth) cutCollections++;
          else { parent.set(k.id, id); next.push(k.id); }
        } else if (found.has(k.id)) repeats++;
        else if (found.size >= maxItems) cutItems++;
        else found.set(k.id, id);
      }
    });
    level = next;
  }
  if (cutItems) notes.push(`${cutItems} items beyond the limit of ${maxItems} were not read`);
  if (cutCollections) notes.push(`${cutCollections} linked collections beyond the limit of ${maxCollections} collections or ${maxDepth} levels were not opened`);
  const look = await workshopLookup([root, ...found.keys()], ctx);
  const rows = [...found].flatMap(([id, via]) => {
    const mod = look.items.get(id);
    if (mod) { mod.author ??= credited.get(id) ?? null; return [{ mod, via }]; }
    missing.push({ id, name: labels.get(id) ?? null, via, ...(look.missing.get(id) ?? { state: "unread", reason: "no answer from Steam" }) });
    return [];
  });
  store().putMods(rows.map((r) => r.mod));
  const self = look.items.get(root), p = top as ItemPage | null;
  if (self) await nameAuthors([self], ctx, 1);
  return {
    id: root, name: p?.title ?? self?.name ?? `Workshop collection ${root}`, author: p?.owner?.name ?? self?.author ?? null, game: self?.game ?? rows[0]?.mod.game ?? null, url: itemUrl(root), items: rows, missing, repeats, cycles, notes,
    collections: [...counts].map(([id, n]) => ({ id, name: labels.get(id) ?? id, parent: parent.get(id) ?? null, items: n })),
  };
}
/** Replaces every Workshop collection among some mod ids with the items it contains. Other ids pass through unchanged. */
export async function flattenCollections(uids: string[], signal?: AbortSignal): Promise<string[]> {
  const ctx = signal ? { signal } : {};
  const ids = uids.flatMap((u) => (u.startsWith("steam:") ? workshopId(u) ?? [] : []));
  if (!ids.length) return uids;
  const look = await workshopLookup(ids, ctx);
  // Collections never have subscribers, so everything else is certainly an item and needs no further request.
  const maybe = ids.filter((id) => { const m = look.items.get(id); return m && (m.extra.isCollection || !m.downloads); });
  const api = maybe.length ? await apiCollections(maybe, ctx) : new Map<string, ApiCollection>();
  const open = new Map<string, string[]>();
  for (const id of maybe) if (api.has(id) || look.items.get(id)!.extra.isCollection) open.set(id, (await expandCollection(id, ctx)).items.map((i) => i.mod.uid));
  return uniq(uids.flatMap((u) => { const id = u.startsWith("steam:") ? workshopId(u) : null; return id ? open.get(id) ?? [`steam:${id}`] : [u]; }));
}

/** Name of each public sort: browse page value and QueryFiles query_type. */
const SORTS: Record<string, [string, number]> = { relevance: ["textsearch", 12], updated: ["lastupdated", 21], downloads: ["totaluniquesubscribers", 9], newest: ["mostrecent", 1], trend: ["trend", 3], rating: ["toprated", 0] };
const needId = (ref: string | undefined): string => {
  const id = ref ? workshopId(ref) : null;
  if (!id) throw new ProviderError("not_found", "pass a Workshop link or numeric id");
  return id;
};
/** A requirement Steam no longer shows can never be installed. It stays visible by name instead of making the mod that needs it unusable. */
async function settle(v: VersionRecord, ctx: Ctx): Promise<VersionRecord> {
  const ids = v.dependencies.flatMap((d) => (d.uid?.startsWith("steam:") ? [d.uid.slice(6)] : []));
  if (!ids.length) return v;
  const look = await workshopLookup(ids, ctx).catch((e: unknown) => { if (ctx.signal?.aborted) throw e; return null; });
  if (!look) return v;
  let unread = !!v.unread;
  const dependencies = v.dependencies.map((d): Dependency => {
    const id = d.uid?.slice(6) ?? "", gap = look.missing.get(id), m = look.items.get(id);
    if (!gap) return m && d.name === id ? { ...d, name: m.name } : d;
    if (gap.state === "unread") unread = true;
    return { ...d, uid: null, name: d.name === id ? `Workshop item ${id}` : `${d.name} (steam:${id})`, note: gap.reason };
  });
  return { ...v, ...(unread ? { unread } : {}), dependencies };
}

export const steam: Provider = {
  id: "steam", label: "Steam Workshop", auth: "optional", credential: "steam", filters: ["tags", "providerSort"],
  coverage: "Without a key: public browse pages for search, plus Valve's keyless item and collection API and public item pages. Requirements then need one page read per item, at about one a second. A Steam Web API key switches search to the official QueryFiles endpoint and reads requirements in batches. Steam keeps no public version history and does not say whether a missing item was deleted or made private.",
  operations: {
    collection: "contents of a collection and the collections linked from it (locator, page, limit)",
    item: "statistics, tags, role, credits, screenshots and required items of one item (locator)",
    history: "dated change notes of one item (locator, page)",
  },
  async inspect(op, args, ctx) {
    if (op === "collection") {
      onlyArgs(args, "locator", "page", "limit", "game");
      const c = await expandCollection(needId(args.locator), ctx), limit = args.limit ?? 40, page = args.page ?? 1;
      const roles: Record<string, number> = {};
      for (const { mod } of c.items) { const r = String(mod.extra.role ?? "unclassified"); roles[r] = (roles[r] ?? 0) + 1; }
      return {
        id: c.id, name: c.name, author: c.author, game: c.game, url: c.url, items: c.items.length, roles, collections: c.collections, missing: c.missing, repeats: c.repeats, cycles: c.cycles, notes: c.notes,
        page, pages: Math.max(1, Math.ceil(c.items.length / limit)),
        rows: c.items.slice((page - 1) * limit, page * limit).map(({ mod: m, via }) => ({ uid: m.uid, name: m.name, author: m.author, role: m.extra.role ?? null, subscribers: m.extra.subscribers ?? null, ...(via !== c.id ? { via } : {}) })),
      };
    }
    const id = needId(args.locator);
    if (op === "history") {
      onlyArgs(args, "locator", "page", "game");
      const { text } = await getText(`https://steamcommunity.com/sharedfiles/filedetails/changelog/${id}${args.page && args.page > 1 ? `?p=${args.page}` : ""}`, { ttl: 6 * HOUR, answerStatus: 500, ...ctx });
      return { id, page: args.page ?? 1, ...changelogPage(text) };
    }
    onlyArgs(args, "locator", "game");
    const m = await steam.get(id, ctx), p = await readPage(id, ctx);
    if (p && !p.children) withRequires(m, p.required.length);
    const x = m.extra;
    return {
      uid: m.uid, name: m.name, author: m.author, credits: p?.creators ?? null, game: m.game, url: m.url, role: x.role ?? null, roleBasis: x.roleBasis ?? null, tags: m.tags, createdAt: m.createdAt, updatedAt: m.updatedAt, changeNotes: p?.changes ?? null,
      lifetimeSubscribers: m.downloads, subscribers: x.subscribers ?? null, favorites: m.likes, visitors: x.views ?? null, stars: p?.stars ?? null, ratings: p?.ratings ?? null, size: m.size, required: p?.children ? null : p?.required.map((r) => ({ uid: `steam:${r.id}`, name: r.name })) ?? null, screenshots: p?.previews.slice(0, 12) ?? [], description: m.body,
    };
  },
  async search(q, game, ctx) {
    const app = game.ids.steam!;
    const tags = [...(q.tags ?? []), ...(q.gameVersion && app === "108600" ? [`Build ${q.gameVersion.replace(/^b(uild)?\s*/i, "").split(".")[0]}`] : [])];
    const want = q.providerSort ?? q.sort ?? "relevance";
    if (!Object.hasOwn(SORTS, want)) throw new ProviderError("unsupported", `Steam Workshop sorts are ${Object.keys(SORTS).join(", ")}`);
    const [sort, type] = SORTS[want]!;
    const key = getCredential("steam");
    if (key) {
      const tagArgs = Object.fromEntries(tags.map((t, i) => [`requiredtags[${i}]`, t]));
      const r = await getJson<{ response: { publishedfiledetails?: Item[] } }>(`${API}/IPublishedFileService/QueryFiles/v1/?${qs({ query_type: type, appid: app, search_text: q.text, numperpage: Math.min(q.limit, 100), page: q.page ?? 1, return_tags: "true", return_vote_data: "true", return_children: "true", return_metadata: "true", filetype: 0, ...tagArgs })}`, { headers: { "x-webapi-key": key }, vary: "key", ttl: 1800_000, ...ctx });
      return nameAuthors((r.response.publishedfiledetails ?? []).filter((x) => x.result === 1).map(toRecord), ctx, 0);
    }
    const tagQs = tags.map((t) => `&requiredtags%5B%5D=${encodeURIComponent(t)}`).join("");
    const { text } = await getText(`https://steamcommunity.com/workshop/browse/?${qs({ appid: app, searchtext: q.text, browsesort: sort, section: "readytouseitems", p: q.page ?? 1 })}${tagQs}`, { ttl: HOUR, ...ctx });
    const page = browseData(text);
    for (const [id, n] of page.names) names.set(id, n);
    const mods = (await workshopItems(browseIds(text).slice(0, q.limit), ctx)).filter((m) => m.game === game.key || m.game === `steam-${app}`);
    for (const m of mods) {
      const r = page.rows.get(m.id);
      m.author ??= names.get(String(m.extra.creator)) ?? null;
      if (!r) continue;
      if (r.total_votes) Object.assign(m.extra, { ratings: r.total_votes, ...(r.star_rating ? { stars: r.star_rating } : {}) });
      withRequires(m, r.num_children ?? null);
      items.set(m.id, { ...m, extra: { ...m.extra } });
    }
    return mods;
  },
  async get(ref, ctx) {
    const id = needId(ref);
    const look = await workshopLookup([id], ctx), m = look.items.get(id);
    if (!m) { const g = look.missing.get(id)!; throw new ProviderError(g.state === "unread" ? "down" : "not_found", `Workshop item ${id} is ${g.reason}`.replace("is could", "could")); }
    return (await nameAuthors([m], ctx, 1))[0]!;
  },
  async versions(ref, ctx) {
    const id = needId(ref);
    const look = await workshopLookup([id], ctx), m = look.items.get(id) ?? await steam.get(id, ctx);
    const rev = `${id}@${m.updatedAt}`;
    const known = store().getVersions(m.uid)?.[0];
    // Requirements only change when the item does, so one page read per revision is enough.
    if (known?.id === rev && !known.unread) return [await settle(known, ctx)];
    let deps: Dependency[] = [], unread = false;
    const need = (r: { id: string; name: string }): Dependency => ({ uid: `steam:${r.id}`, name: r.name || r.id, kind: "required", range: null });
    const kids = m.extra.children as string[] | undefined;
    if (kids) deps = kids.map((k) => need({ id: k, name: k }));
    else if (!m.extra.isCollection) {
      // An unreadable page leaves the requirements unknown. The item itself is known to exist.
      const p = await readPage(id, ctx).catch((e: unknown) => { if (ctx.signal?.aborted) throw e; return null; });
      if (p) {
        deps = p.required.filter((r) => r.id !== id).map(need);
        m.author ??= p.owner?.name ?? names.get(String(m.extra.creator)) ?? null;
        Object.assign(m.extra, pageStats(p));
        withRequires(m, p.required.length);
        items.set(id, { ...m, extra: { ...m.extra } });
        store().putMods([m]);
      } else unread = true;
    }
    const v: VersionRecord = { id: rev, ...(unread ? { unread } : {}), version: (m.updatedAt ?? "").slice(0, 10) || "current", publishedAt: m.updatedAt, channel: "release", gameVersions: m.gameVersions, loaders: [], dependencies: deps, files: [], downloads: m.downloads, changelog: null };
    store().putVersions(m.uid, [v]);
    return [await settle(v, ctx)];
  },
  async changelog(ref, ctx) {
    const { text } = await getText(`https://steamcommunity.com/sharedfiles/filedetails/changelog/${needId(ref)}`, { ttl: 6 * HOUR, answerStatus: 500, ...ctx });
    return changelogPage(text).changes.slice(0, 10).map((c) => `## ${c.at.slice(0, 10)}${c.by ? ` by ${c.by}` : ""}\n${c.text || "(no text)"}`).join("\n\n") || null;
  },
};
