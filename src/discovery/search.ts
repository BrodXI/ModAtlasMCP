import { asksFusionSupport, identityKey, matchFocus, mirrorKey, projectRepo, searchFocus, sourceKey, titleId } from "./evidence.ts";
import { abbreviates, matchListing, NAMED, filedUnder, nameAndAuthor, translated, type Named } from "./names.ts";
import type { Provider } from "../providers/base.ts";
import { loadConfig } from "../config.ts";
import { store, typoReach } from "../db.ts";
import { type GameDef } from "../games.ts";
import { PROVIDERS, providersFor } from "../providers/index.ts";
import { modrinthProjects } from "../providers/modrinth.ts";
import { syncState } from "../providers/thunderstore.ts";
import type { ErrorKind, FilterName, ModKind, ModRecord, ProviderId } from "../types.ts";
import { ProviderError } from "../types.ts";
import { mapPool, uniq } from "../util/pool.ts";
import { splitName, stemmed, editDistance, isStop, jaccard, normName, similarity, stem, words } from "../util/text.ts";
import { parseRequest, buildIn, TONES, type Parsed } from "./concepts.ts";
import { compatibility, targetName, type Want } from "./compat-state.ts";
import { poolIdf, scoreMod, type Factor, type RankContext, type Score } from "./rank.ts";
import { semanticScores } from "./semantic.ts";

export type Mode = "exact" | "search" | "niche";
export interface SearchOptions {
  query: string;
  game: GameDef;
  mode: Mode;
  concepts?: string[];
  gameVersion?: string | null;
  loader?: string | null;
  providers?: string[];
  kinds?: ModKind[];
  providerFilters?: { category?: string; classId?: string; platform?: string; providerSort?: string; tags?: string[] };
  exclude?: string[];
  weights?: Partial<Record<Factor, number>>;
  novelty?: number;
  /** 0..1: how much proven use counts. Used when assembling packs, never for discovery. */
  adoption?: number;
  /** How many top candidates get their full page read before the final ranking. */
  enrich?: number;
  /** Suppress external embedding and vector persistence for queries derived from restricted metadata. */
  allowEmbeddings?: boolean;
  /** Per-provider time limit. Slow providers are reported and skipped. */
  deadlineMs?: number;
  includeDeprecated?: boolean;
  signal?: AbortSignal;
  onProgress?: (note: string) => void;
  /** How many top results have version and loader confirmed against one release; 0 when the caller reads releases itself. */
  verify?: number;
}
export interface Ranked { mod: ModRecord; score: Score; alsoOn: string[]; /** Live alternate listings, never persisted by this layer. */ listings?: ModRecord[] }
export interface ProviderReport { provider: ProviderId; status: "ok" | "partial" | "skipped" | "failed"; hits: number; ms: number; note?: string; /** Why a provider was not fully searched. */ problem?: ErrorKind }
export interface SearchResult {
  results: Ranked[];
  parsed: Parsed;
  providers: ProviderReport[];
  candidates: number;
  /** Spellings searched in addition to what was typed. The typed words are always searched too. */
  corrections: Record<string, string>;
  ms: number;
  notes: string[];
  /** Matches left out because they cannot run on the requested version or loader. */
  excluded?: number;
  /** A page read failed for a passing reason, so the ranking is worth redoing soon. */
  incomplete?: boolean;
}

/** Query budget per live provider: enough to cover the concepts without leaning on slower sites. */
const ALL_KINDS: readonly ModKind[] = ["mod", "modpack", "library", "cosmetic", "translation", "map", "tool", "resource"];
const BUDGET: Partial<Record<ProviderId, number>> = { modrinth: 12, nexus: 8, steam: 5, gamebanana: 4, github: 2, gitlab: 1, curseforge: 8, modio: 5, modworkshop: 5 };

export function liveQueries(p: Parsed, mode: Mode): string[] {
  if (mode === "exact") return [p.text];
  const own = words(p.text).filter((w) => !isStop(w));
  const out: string[] = [];
  if (own.length && own.length <= 4) out.push(own.join(" "));
  // Sites match a short phrase far better than one word out of a sentence: "fishing minigame", not "fishing".
  // Only words from the request itself are paired; the caller's concepts are already phrases of their own.
  const said = new Set(words(p.text));
  const subjects = p.groups.filter((g) => g.source === "request" && said.has(g.name)).map((g) => g.name);
  for (let i = subjects.length - 1; i > 0 && out.length < 4; i--) out.push(`${subjects[i - 1]} ${subjects[i]}`);
  // Round-robin over concepts so each one gets a query before any gets a second.
  for (let round = 0; round < 3; round++)
    for (const g of [...p.groups].sort((a, b) => b.weight - a.weight)) {
      const t = [...g.terms].sort((a, b) => b.w - a.w)[round];
      if (t) out.push(t.raw);
    }
  return uniq(out.map((x) => x.toLowerCase()));
}

/** Project equality requires corroboration. Never mutate or accuse a listing based on prose. */
export function dedupe(mods: ModRecord[]): { mod: ModRecord; alsoOn: string[]; listings: ModRecord[] }[] {
  const groups = new Map<string, ModRecord[]>();
  const unique: ModRecord[][] = [];
  const seen = new Set<string>();
  for (const m of mods) {
    if (seen.has(m.uid)) continue;
    seen.add(m.uid);
    const key = identityKey(m);
    if (!key) { unique.push([m]); continue; }
    const bucket = groups.get(key);
    if (bucket) bucket.push(m); else groups.set(key,[m]);
  }
  for (const all of groups.values()) {
    // Different repositories mean different projects; a listing without one cannot be assigned to either.
    const sources = new Set(all.map((m) => sourceKey(m.sourceUrl)).filter((s) => s !== null));
    if (sources.size > 1) for (const m of all) if (!sourceKey(m.sourceUrl)) unique.push([m]);
    for (const group of sources.size > 1 ? [...sources].map((s) => all.filter((m) => sourceKey(m.sourceUrl) === s)) : [all])
    // Two distinct native IDs on one provider make even this corroboration ambiguous.
    if (new Set(group.map((m) => m.provider)).size !== group.length) for (const m of group) unique.push([m]);
    else unique.push(group);
  }
  const info = (x: ModRecord): number => (x.deprecated ? -5 : 0) + (x.gameVersions.length ? 2 : 0) + (x.body ? 1 : 0) + (x.provider === "github" || x.provider === "gitlab" ? -2 : 0);
  return joinMirrors(joinByRepo(unique)).map((group) => {
    const [mod, ...listings] = group.sort((a, b) => info(b) - info(a) || (b.downloads ?? 0) - (a.downloads ?? 0) || a.uid.localeCompare(b.uid));
    return { mod: mod!, alsoOn: listings.map((x) => x.uid), listings };
  });
}

/**
 * Modrinth's search names no repository, so a listing there cannot be matched to one that does. When another site's
 * listing of the same title names the mod's repository, read those Modrinth projects in one request.
 */
async function linkRepos(pool: ModRecord[], signal?: AbortSignal): Promise<void> {
  const linked = new Set(pool.filter((m) => m.provider !== "modrinth" && projectRepo(m) !== null).map((m) => titleId(m.name)));
  const want = pool.filter((m) => m.provider === "modrinth" && m.sourceUrl === null && linked.has(titleId(m.name))).slice(0, 20);
  if (!want.length) return;
  const stop = AbortSignal.timeout(4000);
  const full = await modrinthProjects(want.map((m) => m.id), { signal: signal ? AbortSignal.any([signal, stop]) : stop }).catch(() => []);
  signal?.throwIfAborted();
  const source = new Map(full.map((m) => [m.uid, m.sourceUrl]));
  // Replace rather than change: the records may be shared with the provider's cache.
  pool.forEach((m, i) => { const url = source.get(m.uid); if (url) pool[i] = { ...m, sourceUrl: url }; });
}

/** Groups that point at one project repository under one title are one project, unless a provider then appears twice. */
function joinByRepo(groups: ModRecord[][]): ModRecord[][] {
  const shared = new Map<string, ModRecord[][]>();
  const out: ModRecord[][] = [];
  for (const group of groups) {
    const m = group.find((x) => projectRepo(x) !== null);
    if (!m?.game) { out.push(group); continue; }
    const key = JSON.stringify([m.game, titleId(m.name), projectRepo(m)]);
    const same = shared.get(key);
    if (same) same.push(group); else shared.set(key, [group]);
  }
  for (const same of shared.values()) {
    const all = same.flat();
    if (new Set(all.map((m) => m.provider)).size === all.length) out.push(all); else out.push(...same);
  }
  return out;
}

/** Groups holding the same page address and description are one project, unless repositories differ or a provider would appear twice. */
function joinMirrors(groups: ModRecord[][]): ModRecord[][] {
  const out: ModRecord[][] = [];
  const at = new Map<string, number[]>();
  for (const group of groups) {
    const keys = uniq(group.map(mirrorKey).filter((k) => k !== null));
    out.push(group);
    for (const k of keys) at.set(k, [...(at.get(k) ?? []), out.length - 1]);
  }
  for (const places of at.values()) {
    const live = uniq(places).filter((i) => out[i]!.length);
    const all = live.flatMap((i) => out[i]!);
    if (live.length < 2 || new Set(all.map((m) => m.provider)).size !== all.length || new Set(all.map((m) => sourceKey(m.sourceUrl)).filter((s) => s !== null)).size > 1) continue;
    out[live[0]!] = all;
    for (const i of live.slice(1)) out[i] = [];
  }
  return out.filter((g) => g.length);
}

/** Forge, fabric and quilt are also things people build and craft, so they need wording that means the loader. */
export function loaderInText(q: string): string | null {
  const m = /\b(neoforge)\b|\b(fabric|quilt|forge)\s+(?:v?\d+\.\d|mods\b|modpacks?\b|(?:mod\s*)?loader\b)|\b\d+\.\d+(?:\.\d+)?\s+(fabric|quilt|forge)\b|\b(?:for|on)\s+(fabric|quilt|forge)\s*(?:$|[,.;)])/i.exec(q);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4])?.toLowerCase() ?? null;
}

/** These catalogs implement their own freshness, permission and filter-aware lookup. */
const genericIndex = (m: Pick<ModRecord, "provider">): boolean => m.provider !== "curseforge" && m.provider !== "modio";

export function scopedFilters(id: ProviderId, filters: SearchOptions["providerFilters"]) {
  const can = PROVIDERS[id].filters;
  return Object.fromEntries(wantedFilters(filters).filter((k) => can?.includes(k)).map((k) => [k, filters![k]])) as NonNullable<typeof filters>;
}
const wantedFilters = (f: SearchOptions["providerFilters"]): FilterName[] =>
  (["category", "classId", "platform", "providerSort", "tags"] as const).filter((k) => (k === "tags" ? !!f?.tags?.length : !!f?.[k]));
export function isExcluded(m: ModRecord, ex: readonly string[]): boolean {
  if (!ex.length) return false;
  const hay = stemmed(`${splitName(m.name)} ${m.name} ${m.author ?? ""} ${m.tags.join(" ")}`);
  return ex.some((e) => { const x = e.trim(); return !!x && (m.uid.toLowerCase() === x.toLowerCase() || (!x.includes(":") && !!stemmed(x).trim() && hay.includes(` ${stemmed(x).trim()} `))); });
}
const sig = (m: ModRecord): Set<string> => new Set(words(`${m.name} ${m.summary}`).filter((w) => !isStop(w)).map(stem));

/** Greedy re-ordering that trades a little score for variety, so ten results are not ten copies of one idea. */
export function diversify(list: Ranked[], strength: number, take: number): Ranked[] {
  const pool = list.slice(0, Math.max(take * 4, 60)).map((r) => ({ r, s: sig(r.mod), pen: 0 }));
  const out: Ranked[] = [];
  const authors = new Map<string, number>();
  while (pool.length && out.length < take) {
    let bi = 0, bv = -Infinity;
    pool.forEach((p, i) => {
      const v = p.r.score.total - p.pen * strength - (authors.get(p.r.mod.author ?? "") ?? 0) * 3 * (p.r.mod.author ? 1 : 0);
      if (v > bv) { bv = v; bi = i; }
    });
    const [p] = pool.splice(bi, 1);
    out.push(p!.r);
    if (p!.r.mod.author) authors.set(p!.r.mod.author, (authors.get(p!.r.mod.author) ?? 0) + 1);
    for (const q of pool) q.pen = Math.max(q.pen, jaccard(q.s, p!.s));
  }
  const chosen = new Set(out);
  return [...out, ...list.filter((r) => !chosen.has(r))];
}

/**
 * A project can list the version and the loader without any one release having both. Asks the provider about the
 * leading entries, and fills `verified`. Returns how many could not be asked just now.
 */
export async function verifyFits(mods: readonly ModRecord[], want: Want, verified: Map<string, boolean>, signal?: AbortSignal): Promise<number> {
  const { gameVersion, loader } = want;
  if (!gameVersion || !loader) return 0;
  const stop = AbortSignal.timeout(8000);
  const s = signal ? AbortSignal.any([signal, stop]) : stop;
  let missed = 0;
  await mapPool(mods.filter((m) => !verified.has(m.uid) && PROVIDERS[m.provider].fits && compatibility(m, want).pending), 12, async (m) => {
    try {
      const fits = await PROVIDERS[m.provider].fits!(m.id, { gameVersion, loader }, { signal: s });
      if (fits !== null) verified.set(m.uid, fits);
    } catch { missed++; }
  });
  signal?.throwIfAborted();
  return missed;
}

/** Reads full pages for the given mods, at most `n` at a time, tolerating individual failures. */
export async function enrich(mods: ModRecord[], signal?: AbortSignal, timeoutMs = 8000, missed?: () => void): Promise<ModRecord[]> {
  const stop = AbortSignal.timeout(timeoutMs);
  const s = signal ? AbortSignal.any([signal, stop]) : stop;
  const out = await mapPool(mods, 10, async (m) => {
    if (m.body !== null) return m;
    const age = genericIndex(m) ? store().bodyAge(m.uid) : null;
    if (age !== null && age < 7 * 864e5) return store().getMod(m.uid) ?? m;
    if (s.aborted) { missed?.(); return m; }
    try {
      const full = await PROVIDERS[m.provider].get(m.id, { signal: s });
      return { ...m, ...full, game: m.game, author: full.author ?? m.author, tags: full.tags.length ? full.tags : m.tags, kind: m.kind, extra: { ...m.extra, ...full.extra } };
    } catch (e) {
      if (s.aborted || (e instanceof ProviderError && ["timeout", "down", "rate_limit"].includes(e.kind))) missed?.();
      return m;
    }
  });
  remember(out.filter((m, i) => m !== mods[i] && genericIndex(m)));
  signal?.throwIfAborted();
  return out;
}

/** The local index only speeds up later searches, so failing to write it never discards what a provider answered. */
function remember(mods: readonly ModRecord[]): string | null {
  try { store().putMods(mods); return null; } catch (e) { return `local index not updated: ${(e as Error).message.slice(0, 120)}`; }
}

const spelling = new Set<string>();
/** Suggests a spelling from gameplay vocabulary first (works on an empty index), then from the indexed mods. */
function correctWord(w: string, vocab: ReadonlySet<string>): string | null {
  const s = stem(w);
  if (s.length < 4 || /\d/.test(s) || vocab.has(s) || store().knownWord(w)) return null;
  const max = typoReach(s);
  let best: string | null = null, bd = max + 1;
  for (const v of vocab) { const d = editDistance(s, v, max); if (d < bd) { bd = d; best = v; } }
  return best ?? store().correct(w);
}
function lexicon(): Set<string> {
  if (!spelling.size) {
    const all = parseRequest("flashlight headlamp fusion pitch black forest woodland flashlight abandoned village unlit survival temperature realism handling horror isolation hallucination mimic impostor stalker smart ai monster paranoia atmosphere dynamic npc ragdoll gore audio weapon tactical cinematic temperature winter weather food survival scavenge realism immersion exploration persistent multiplayer performance qol building vehicle magic quest stealth graphics animals medical economy", null);
    for (const g of all.groups) for (const t of g.terms) for (const w of t.t.split(" ")) if (w.length > 3) spelling.add(w);
    for (const t of Object.values(TONES)) for (const w of words(`${t.on} ${t.terms}`)) spelling.add(stem(w));
  }
  return spelling;
}

export async function searchMods(o: SearchOptions): Promise<SearchResult> {
  const t0 = performance.now();
  const cfg = loadConfig();
  const db = store();
  const corrections: Record<string, string> = {};
  const notes: string[] = [];
  const gameVersion = o.gameVersion ?? (o.game.key === "minecraft" && o.mode !== "exact" ? /\b(1\.\d{1,2}(?:\.\d{1,2})?)\b/.exec(o.query)?.[1] : null) ?? (o.mode !== "exact" ? buildIn(o.query, o.game)?.version : null) ?? null;
  const loader = o.loader ?? (o.game.key === "minecraft" && o.mode !== "exact" ? loaderInText(o.query) : null) ?? null;
  const own = new Set([...words(o.game.name), ...o.game.vocabulary, ...o.game.aliases.flatMap(words)]);
  if (o.mode !== "exact")
    for (const w of new Set(words(o.query))) {
      // Capitals inside a word or throughout it ("ArcCW", "MINERVA") mark a name, not a typing slip.
      if (isStop(w) || own.has(w) || new RegExp(`\\b(?:${w.toUpperCase()}|\\w+[A-Z]\\w*)\\b`).exec(o.query)?.[0].toLowerCase() === w) continue;
      const c = correctWord(w, lexicon());
      if (c && c !== w && c !== stem(w)) corrections[w] = c;
    }
  const read = (q: string): Parsed => parseRequest(q, o.game, o.concepts ?? [], o.mode !== "exact");
  const parsed = read(o.query);
  /** The same request with the suggested spellings; its concepts are added to the typed ones, never put in their place. */
  const respelled = (): Parsed | null => Object.keys(corrections).length ? read(Object.entries(corrections).reduce((q, [w, c]) => q.replace(new RegExp(`\\b${w}\\b`, "gi"), c), o.query)) : null;
  if (o.mode === "exact") parsed.text = words(o.query).filter((w) => !["mod", "the"].includes(w)).join(" ") || o.query;
  if (o.mode !== "exact" && /\b(?:alternative|replacement|successor)s?\b/i.test(o.query) && !o.concepts?.length) {
    const meta = new Set(["active","actively","maintained","discontinued","abandoned","recent","recently","updated","maintain","alternative","alternatives","replacement","replacements","successor","successors","current","working","outdated","deprecated","original"]);
    if (!words(parsed.text).some((word) => !isStop(word) && !meta.has(word))) {
      return {results:[],parsed,providers:[],candidates:0,corrections,ms:Math.round(performance.now()-t0),notes:["Name the discontinued project or describe what it does to find an actively maintained alternative."]};
    }
  }
  const { run: candidates, skipped } = providersFor(o.game, o.providers);
  const filters = o.providerFilters;
  const wanted = wantedFilters(filters);
  const requestedFilters = wanted.length > 0;
  const run = candidates.filter((p) => {
    const supported = wanted.every((k) => p.filters?.includes(k));
    if (!supported) skipped.push({provider:p.id,reason:"requested provider-specific filters cannot be enforced here; no unfiltered results included"});
    return supported;
  });
  if (requestedFilters && !run.length) notes.push("No enabled provider for this game can enforce every requested filter.");
  if (filters?.providerSort && run.length) notes.push("Provider sort controls candidate retrieval. The merged results below are ranked by ModAtlas; use the provider catalog view for native ordering.");
  const reports: ProviderReport[] = skipped.map((s) => ({ provider: s.provider, status: "skipped", hits: 0, ms: 0, note: s.reason, ...(s.reason.startsWith("needs a credential") ? { problem: "auth" as const } : {}) }));
  const found = new Map<string, ModRecord>();
  const take = (ms: ModRecord[]): number => {
    let n = 0;
    for (const m of ms) {
      if (m.game !== null && m.game !== o.game.key) continue; // strict game filter
      const old = found.get(m.uid);
      if (!old) n++;
      if (!old || (m.body && !old.body)) found.set(m.uid, m);
    }
    return n;
  };
  const alt = respelled();
  const queries = uniq([...liveQueries(parsed, o.mode), ...(alt ? liveQueries(alt, o.mode) : [])]);
  const deadline = o.deadlineMs ?? 5000;

  const ask = (list: readonly Provider[], queries: string[], unfiltered = false): Promise<unknown> => Promise.all(list.map(async (p) => {
    const t = performance.now();
    const stop = AbortSignal.timeout(deadline);
    const signal = o.signal ? AbortSignal.any([stop, o.signal]) : stop;
    const qs = p.indexed ? queries.slice(0, p.id === "thunderstore" && !syncState(o.game.ids.thunderstore!) ? 5 : 1) : queries.slice(0, BUDGET[p.id] ?? 4);
    const warnings = new Set<string>();
    let hits = 0, failed = 0, err: ProviderError | null = null;
    const regulated = p.id === "curseforge" || p.id === "modio";
    let throttled = false, unsaved: string | null = null;
    await mapPool(qs, regulated ? 2 : Math.max(qs.length,1), async (text) => {
      if (throttled) { failed++; return; }
      try {
        const r = await p.search({ ...scopedFilters(p.id, o.providerFilters), text, limit: o.mode === "exact" ? 20 : 30, gameVersion: unfiltered ? null : gameVersion, loader: unfiltered ? null : loader, kinds: o.kinds ?? (o.mode === "exact" ? [...ALL_KINDS] : null) }, o.game, { signal });
        for (const m of r) if (m.extra.discoveryCoverage === "partial" || m.extra.discoveryCoverage === "stale") {
          const note = m.extra.discoveryNote;
          warnings.add(typeof note === "string" ? note.slice(0, 200) : "partial coverage from provider fallback");
        }
        hits += take(r);
        unsaved = remember(r.filter(genericIndex)) ?? unsaved;
      } catch (e) {
        failed++;
        err = e instanceof ProviderError ? e : new ProviderError("bad_response", (e as Error).message);
        if (regulated && err.kind === "rate_limit") throttled = true;
      }
    });
    if (unsaved) warnings.add(unsaved);
    const e = err as ProviderError | null;
    const problem = e ? { problem: stop.aborted ? "timeout" as const : e.kind } : {};
    const before = reports.findIndex((r) => r.provider === p.id);
    if (before >= 0) {
      const prior = reports[before]!;
      prior.hits += hits;
      prior.ms += Math.round(performance.now() - t);
      if (failed || warnings.size) { prior.status = prior.status === "failed" && failed === qs.length ? "failed" : "partial"; prior.note ??= [...warnings][0] ?? e?.message ?? "partial provider coverage"; if (e) prior.problem ??= e.kind; }
      return;
    }
    reports.push({ provider: p.id, hits, ms: Math.round(performance.now() - t), status: !failed && !warnings.size ? "ok" : failed === qs.length ? "failed" : "partial", ...problem,
      ...(e ? { note: stop.aborted ? `stopped at the ${deadline / 1000}s limit` : e.message } : warnings.size ? { note: [...warnings].join("; ").slice(0, 400) } : {}) });
    o.onProgress?.(`${p.label}: ${hits} candidates`);
  }));
  // What was typed, and the same without "the" and "mod". Case is kept: it tells an acronym from a word.
  const asked = uniq([o.query.trim(), o.query.replace(/\b(?:the|mod)\b/gi, " ").replace(/\s+/g, " ").trim()]).filter(Boolean);
  const named = (m: ModRecord): Named => asked.map((q) => matchListing(m, q)).reduce((a, b) => (b.score > a.score ? b : a));
  const credited = nameAndAuthor(o.query);
  await ask(run, queries);
  // A kind of content is asked for. Text relevance alone can bury the mods most people mean by it, so ask once by use.
  const kindAsked = o.mode === "exact" || requestedFilters ? undefined : searchFocus(o.query).find((f) => f.label === "guns" || f.label === "weapons");
  if (kindAsked && run.some((p) => p.id === "modrinth")) {
    const signal = o.signal ? AbortSignal.any([AbortSignal.timeout(deadline), o.signal]) : AbortSignal.timeout(deadline);
    await PROVIDERS.modrinth.search({ text: kindAsked.label.slice(0, -1), limit: 20, sort: "downloads", gameVersion, loader, kinds: o.kinds ?? null }, o.game, { signal })
      .then((r) => { take(r); remember(r); }, () => undefined);
  }
  // "Sodium by jellysquid3": no site searches both at once, so ask for the name alone and check the credit here.
  if (o.mode === "exact" && credited && ![...found.values()].some((m) => named(m).score >= NAMED)) await ask(run.filter((p) => !p.indexed && !reports.some((r) => r.provider === p.id && r.status === "failed")), [words(credited.name).join(" ")]);
  /** Only what the caller passed excludes anything; a version or loader read out of the wording only affects ranking. */
  const required: Want = { gameVersion: o.gameVersion ?? null, loader: o.loader ?? null };
  const filtering = !!(required.gameVersion || required.loader);
  // A catalogue that filters on the server hides the mod asked for when it does not fit. Look once without the filter,
  // so it can be reported as incompatible instead of as nonexistent.
  if (o.mode === "exact" && filtering && ![...found.values()].some((m) => named(m).score >= NAMED))
    await ask(run.filter((p) => p.fits && !reports.some((r) => r.provider === p.id && r.status === "failed")), [parsed.text], true);
  if (o.mode === "exact" && ![...found.values()].some((m) => named(m).score >= 0.8) && !db.searchName(parsed.text, { game: o.game.key, limit: 3 }).some((m) => genericIndex(m) && run.some((p) => p.id === m.provider) && named(m).score >= 0.8)) {
    // Probably a typo. Sites match prefixes and single words, so ask with the part most likely to be right.
    const ws = parsed.text.split(" ").filter((w) => w.length > 2).sort((a, b) => b.length - a.length);
    const guess = ws.length > 1 ? ws.slice(0, 2) : ws.map((w) => w.slice(0, Math.max(3, Math.ceil(w.length * 0.6))));
    await ask(run.filter((p) => !p.indexed && !reports.some((r) => r.provider === p.id && r.status === "failed")), uniq(guess).filter((g) => g !== parsed.text));
  }
  // Nexus orders by text relevance, which can bury the mod everyone means under its own add-ons. Ask once by endorsements.
  if (o.mode === "exact" && !requestedFilters && run.some((p) => p.id === "nexus") && ![...found.values()].some((m) => m.provider === "nexus" && named(m).score >= 0.99)) {
    const signal = o.signal ? AbortSignal.any([AbortSignal.timeout(deadline), o.signal]) : AbortSignal.timeout(deadline);
    await PROVIDERS.nexus.search({ text: parsed.text, limit: 10, providerSort: "endorsements", nameContains: true, gameVersion, loader, kinds: o.kinds ?? [...ALL_KINDS] }, o.game, { signal })
      .then((r) => { take(r); remember(r.filter(genericIndex)); }, () => undefined);
  }
  const ts = o.game.ids.thunderstore;
  if (o.mode === "exact" && ts && !syncState(ts) && run.some((p) => p.id === "thunderstore") && ![...found.values()].some((m) => named(m).score >= NAMED)) {
    // First use of this game: the live listing hides deprecated mods and cannot fix typos. One wait beats a confident wrong name.
    o.onProgress?.("downloading the game's catalogue once, about 20 s for the largest games");
    const done = await Promise.race([PROVIDERS.thunderstore.sync!(o.game, {}).then(() => true, () => false), new Promise<boolean>((r) => setTimeout(() => r(false), 40_000).unref())]);
    if (!done) notes.push("The Thunderstore catalogue is still downloading, so this name may resolve better in a minute.");
  }
  o.signal?.throwIfAborted();

  // The local index holds full catalogues for some providers and everything seen before for the rest.
  // Indexed rows cannot be checked against a provider-specific filter, so a filtered request uses live answers only.
  const ids = requestedFilters ? [] : run.map((p) => p.id).filter((id) => genericIndex({ provider: id }));
  if (ids.length) {
    if (o.mode === "exact") {
      take(db.searchName(parsed.text, { game: o.game.key, limit: 80 }).filter((m) => ids.includes(m.provider)));
      take(db.searchText([parsed.text], { game: o.game.key, providers: ids, limit: 40 }));
      if (credited) take(db.searchName(credited.name, { game: o.game.key, limit: 40 }).filter((m) => ids.includes(m.provider)));
      // Letters that stand for a title share no trigram with it, so acronyms need their own lookup.
      take(db.initials(o.query, o.game.key).filter((m) => ids.includes(m.provider) && abbreviates(o.query, m.name, true)));
    } else {
      const strong = uniq(parsed.groups.flatMap((g) => g.terms.filter((t) => t.w >= 0.5).map((t) => t.raw)));
      // One query per concept keeps a common concept from crowding out a rare one.
      for (const g of parsed.groups) take(db.searchText(g.terms.map((t) => t.raw), { game: o.game.key, providers: ids, limit: 120 }));
      take(db.searchText(strong, { game: o.game.key, providers: ids, limit: 300 }));
    }
    for (const r of reports) if (r.status !== "skipped" && PROVIDERS[r.provider].indexed) r.hits = [...found.values()].filter((m) => m.provider === r.provider).length;
  }

  const wantsCosmetic = /\b(suits?|skins?|cosmetics?|posters?|emotes?|hats?|clothes|clothing|avatars?|retexture)\b/i.test(o.query);
  const kinds = o.kinds ?? (o.mode === "exact" ? null : (["mod", "tool", "map", "resource", ...(wantsCosmetic ? ["cosmetic"] : [])] as ModKind[]));
  const ex = [...cfg.exclude, ...(o.exclude ?? [])];
  const pool = [...found.values()].filter((m) => (cfg.allowNsfw || !m.nsfw) && (!kinds || kinds.includes(m.kind)) && !isExcluded(m, ex) && (o.includeDeprecated || o.mode === "exact" || !m.deprecated));

  // A word that some listing actually uses is a word, not a typo.
  if (Object.keys(corrections).length) {
    const used = new Set(pool.flatMap((m) => words(`${m.name} ${splitName(m.name)} ${m.summary}`)));
    for (const w of Object.keys(corrections)) if (used.has(w)) delete corrections[w];
    const have = new Set(parsed.groups.map((g) => g.name));
    parsed.groups.push(...(respelled()?.groups.filter((g) => !have.has(g.name)) ?? []));
  }
  const ctx: RankContext = { parsed, game: o.game, gameVersion, loader, focus: searchFocus([o.query, ...Object.values(corrections)].join(" ")), novelty: o.novelty ?? (o.mode === "niche" ? Math.max(cfg.novelty, 0.8) : cfg.novelty), adoption: o.adoption ?? 0, weights: { ...(cfg.weights as RankContext["weights"]), ...o.weights }, idf: poolIdf(pool, parsed) };
  await linkRepos(pool, o.signal);
  const verified = new Map<string, boolean>();
  ctx.verified = verified;
  const ruledOut = (m: ModRecord): boolean => filtering && compatibility(m, required, verified.get(m.uid)).state === "incompatible";
  const dropped = new Map<string, ModRecord>(pool.filter(ruledOut).map((m) => [m.uid, m]));
  /** The listings of one project that may still be offered. */
  const eligible = (all: ModRecord[]): ModRecord[] => {
    const ok = all.filter((m) => !ruledOut(m));
    // When every listing that states releases rules the target out, the bare source code is not a way around that.
    return ok.length < all.length && ok.every((m) => (m.provider === "github" || m.provider === "gitlab") && compatibility(m, required).state === "unknown") ? [] : ok;
  };
  const entries = dedupe(pool).flatMap((e) => {
    const [mod, ...listings] = eligible([e.mod, ...e.listings]);
    return mod ? [{ mod, alsoOn: listings.map((m) => m.uid), listings }] : [];
  });
  let unverified = 0;
  /**
   * Confirms the leading results against single releases. One that fails is removed, another listing of the same
   * project takes its place if it has one, and whatever moves up is checked in turn.
   */
  const confirm = async (list: Ranked[], score: (e: { mod: ModRecord; alsoOn: string[]; listings?: ModRecord[] }) => Ranked | null): Promise<Ranked[]> => {
    const top = o.verify ?? 20;
    const want: Want = { gameVersion, loader };
    for (let round = 0; round < 3 && top > 0; round++) {
      const lead = list.slice(0, top).map((r) => r.mod);
      const before = verified.size;
      unverified = await verifyFits(lead, want, verified, o.signal);
      if (verified.size === before) break;
      list = list.flatMap((r) => {
        if (!verified.has(r.mod.uid)) return [r];
        let e: { mod: ModRecord; alsoOn: string[]; listings?: ModRecord[] } = r;
        if (ruledOut(r.mod)) {
          dropped.set(r.mod.uid, r.mod);
          const [next, ...rest] = eligible([r.mod, ...(r.listings ?? [])]);
          if (!next) return [];
          e = { mod: next, alsoOn: rest.map((m) => m.uid), listings: rest };
        }
        const again = score(e);
        return again ? [again] : [];
      }).sort((a, b) => b.score.total - a.score.total);
    }
    if (unverified) notes.push(`${unverified} release check(s) failed just now; those show compatibility as unconfirmed.`);
    return list;
  };
  /** Says what was left out, so that "not shown" is never read as "does not exist". */
  const exclusions = (relevant: (m: ModRecord) => number): number => {
    const out = [...dropped.values()].map((m) => ({ m, s: relevant(m) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || (b.m.downloads ?? 0) - (a.m.downloads ?? 0));
    // Name each project once, with every listing of it, so none seems to have been overlooked.
    // Grouping reorders, so put the closest matches back first before naming three.
    const place = new Map(out.map((x, i) => [x.m.uid, i]));
    const first = (e: { mod: ModRecord; alsoOn: string[] }): number => Math.min(...[e.mod.uid, ...e.alsoOn].map((u) => place.get(u)!));
    const named3 = dedupe(out.map((x) => x.m)).sort((a, b) => first(a) - first(b)).slice(0, 3).map((e) => `${e.mod.name} (${[e.mod.uid, ...e.alsoOn].join(", ")})`);
    if (out.length) notes.push(`Left out ${out.length} match(es) incompatible with ${targetName(required)}, including ${named3.join(", ")}.`);
    return out.length;
  };
  if (o.mode === "exact") {
    const used = (m: ModRecord): number => m.downloads ?? m.likes ?? 0;
    const titles = pool.map((m) => m.name);
    const byName = ({ mod, alsoOn, listings }: { mod: ModRecord; alsoOn: string[]; listings?: ModRecord[] }): Ranked => {
      const s = scoreMod(mod, ctx);
      let n = named(mod);
      if (n.score >= NAMED && filedUnder(mod.name, o.query, titles)) n = { ...n, score: 0.77, kind: "extension" };
      const base = n.score === 1 ? 100 : n.score >= NAMED ? n.score * 100 - 3 + Math.min(3, Math.log10(used(mod) + 1) / 2.5) : n.score * 83 + Math.min(3, Math.log10(used(mod) + 1) / 3);
      const reasons = [...(n.kind === "acronym" ? ["title spells out the letters asked for"] : n.kind === "framework" ? ["the base or framework of that name"] : []), ...(n.author?.ok ? [`by ${n.author.wanted}`] : []), ...s.reasons];
      const warnings = [...(n.kind === "extension" ? ["carries the name but is something more, likely an add-on"] : []), ...(n.author && !n.author.ok ? [`not credited to ${n.author.wanted}`] : []), ...s.warnings];
      // A name match says nothing about whether it runs: unconfirmed ranks below confirmed, and incompatible far below both.
      const misfit = s.compatibility === "incompatible" ? 40 : s.compatibility === "unknown" ? 5 : 0;
      return { mod, alsoOn, ...(listings ? { listings } : {}), score: { ...s, reasons, warnings, total: Math.round((base - misfit - (mod.deprecated ? 6 : 0) - (mod.extra.reuploadOf ? 10 : 0) - (mod.provider === "github" || mod.provider === "gitlab" ? 5 : 0)) * 10) / 10, factors: { ...s.factors, relevance: n.score } } };
    };
    const close = (r: Ranked): boolean => (r.score.factors.relevance ?? 0) > 0.45;
    const results = await confirm(entries.map(byName).filter(close).sort((a, b) => b.score.total - a.score.total || used(b.mod) - used(a.mod)), (e) => { const r = byName(e); return close(r) ? r : null; });
    const excluded = exclusions((m) => { const s = named(m).score; return s > 0.45 ? s : 0; });
    const present = [...dropped.values()].some((m) => named(m).score >= NAMED);
    if (results.length && !present && !results.some((r) => (r.score.factors.relevance ?? 0) >= NAMED && !r.score.warnings.some((w) => w.startsWith("not credited")))) notes.push(`No listing found is called "${o.query.trim()}"; these are the closest names.`);
    return { results, parsed, providers: reports, candidates: found.size, corrections, notes, ms: Math.round(performance.now() - t0), ...(excluded ? { excluded } : {}), ...(unverified ? { incomplete: true } : {}) };
  }

  const rank = (list: { mod: ModRecord; alsoOn: string[]; listings?: ModRecord[] }[]): Ranked[] => list.map((e) => ({ ...e, score: scoreMod(e.mod, ctx) })).filter((r) => (r.score.factors.relevance ?? 0) >= 0.18).sort((a, b) => b.score.total - a.score.total);
  let ranked = rank(entries);
  // A popular multiplayer framework cannot answer a request for a flashlight. Keep partial
  // evidence (clearly labelled), but never present unrelated topic-only results as a match.
  if (ctx.focus?.length) {
    const all = ranked;
    ranked = all.filter((r) => ctx.focus!.every((f) => matchFocus(r.mod,f) > 0));
    // A request naming several subjects may have no single answer. Listings covering some of them
    // are still evidence, as long as each one says what it lacks.
    if (!ranked.length && ctx.focus.length > 1) {
      ranked = all.flatMap((r) => {
        const missing = ctx.focus!.filter((f) => matchFocus(r.mod,f) === 0).map((f) => f.label);
        return missing.length < ctx.focus!.length ? [{ ...r, score: { ...r.score, warnings: [`nothing in the listing about: ${missing.join(", ")}`, ...r.score.warnings] } }] : [];
      });
      if (ranked.length) notes.push("No single listing covers every part of the request; these cover only some of it.");
    }
  }
  if (!ranked.length && ctx.focus?.length) notes.push("No candidates describe the requested subject in the available listings.");
  // Without this a map request answered by code mods reads as if no such map existed.
  if (o.game.key === "bonelab" && /\b(?:maps?|levels?|avatars?|spawnables?)\b/i.test(o.query) && reports.some((r) => r.provider === "modio" && (r.status === "failed" || r.status === "skipped")))
    notes.push("Most BONELAB maps, avatars and spawnables are on mod.io, which was not fully searched. A free mod.io API key (run mod-atlas ui) adds them.");
  const n = o.enrich ?? 0;
  let missed = 0;
  if (n > 0 && ranked.length) {
    o.onProgress?.(`reading ${Math.min(n, ranked.length)} mod pages`);
    const top = ranked.slice(0, n);
    const full = await enrich(top.map((r) => r.mod), o.signal, 8000, () => missed++);
    if (missed) notes.push(`${missed} mod page(s) could not be read just now; those are ranked on their listing alone.`);
    ranked = [...rank(top.map((r, i) => ({ ...r, mod: full[i]! }))), ...ranked.slice(n)].sort((a, b) => b.score.total - a.score.total);
  }
  ranked = await confirm(ranked, (e) => rank([e])[0] ?? null);
  const excluded = exclusions((m) => { const s = scoreMod(m, { ...ctx, gameVersion: null, loader: null }).factors.relevance ?? 0; return s >= 0.18 && (!ctx.focus?.length || ctx.focus.every((f) => matchFocus(m, f) > 0)) ? s : 0; });
  if (cfg.embeddings && o.allowEmbeddings !== false) {
    const semanticPool = ranked.slice(0, 60).filter((r) => genericIndex(r.mod));
    const sem = !semanticPool.length ? [] : await semanticScores(cfg.embeddings, o.query, semanticPool.map((r) => `${r.mod.name}. ${r.mod.summary}`), o.signal).catch(() => null);
    if (sem) { semanticPool.forEach((r, i) => { r.score.total = Math.round((r.score.total * 0.75 + sem[i]! * 25) * 10) / 10; }); ranked.sort((a, b) => b.score.total - a.score.total); }
    else notes.push("embedding endpoint unreachable; ranked without semantic scores");
  }
  ranked = diversify(ranked, o.mode === "niche" ? 28 : 16, 60);
  // "Fusion weapons" names one thing, so its two words are not themes that each deserve places near the top.
  if (!ctx.focus?.some((f) => f.label === "guns" || f.label === "weapons")) ranked = cover(ranked, parsed);
  // "Gun mods" expects the ones people actually play near the top. A niche request asks for the opposite.
  // A compatibility the request names comes first, so popularity is not moved ahead of it.
  const kind = o.mode !== "niche" && !asksFusionSupport(parsed.text) ? ctx.focus?.find((f) => f.label === "guns" || f.label === "weapons") : undefined;
  if (kind) {
    const lead = ranked.filter((r) => matchFocus(r.mod, kind) === 1 && !/add-?on/i.test(r.mod.name)).sort((a, b) => (b.mod.downloads ?? 0) - (a.mod.downloads ?? 0)).slice(0, 2);
    ranked = [...lead, ...ranked.filter((r) => !lead.includes(r))];
  }
  return { results: ranked, parsed, providers: reports, candidates: found.size, corrections, notes, ms: Math.round(performance.now() - t0), ...(excluded ? { excluded } : {}), ...(missed || unverified ? { incomplete: true } : {}) };
}

/** Themes too broad to stand for a part of a request. */
const BROAD = new Set(["survival", "realism", "immersion", "exploration", "persistent world"]);
/** Themes where the widely used answer is the useful one. */
const ESTABLISHED = new Set(["performance", "quality of life"]);
/**
 * "Snowy survival with performance mods" asks for two things. A single score lets whichever is better described
 * fill the first page, so each named theme gets its two best listings near the top.
 */
export function cover(ranked: Ranked[], parsed: Parsed): Ranked[] {
  const themes = parsed.groups.filter((g) => g.source === "expanded" && !BROAD.has(g.name));
  if (themes.length < 2) return ranked;
  const picks: Ranked[][] = themes.map((g) => {
    const has = (r: Ranked): boolean => { const t = stemmed(`${r.mod.name} ${r.mod.summary} ${r.mod.tags.join(" ")}`); return g.terms.some((x) => x.w >= 0.75 && t.includes(` ${x.t} `)); };
    const hits = ranked.filter(has);
    if (ESTABLISHED.has(g.name)) hits.sort((a, b) => (b.mod.downloads ?? 0) - (a.mod.downloads ?? 0));
    return hits.slice(0, 2);
  });
  const lead = uniq([0, 1].flatMap((i) => picks.flatMap((p) => (p[i] ? [p[i]!] : []))));
  return [...lead, ...ranked.filter((r) => !lead.includes(r))];
}

/** Live mods that look like a continuation of a dead one. */
export function successors(m: ModRecord): ModRecord[] {
  const n = normName(m.name);
  if (n.length < 4) return [];
  return store().searchName(m.name, { game: m.game, limit: 60 }).filter((x) => {
    if (!genericIndex(x) || x.uid === m.uid || x.deprecated || x.kind === "modpack" || (x.updatedAt ?? "") <= (m.updatedAt ?? "")) return false;
    // "Translations for Sodium" and "Extras for Sodium" serve the mod; they do not carry it on.
    if ((translated(x.name) && !translated(m.name)) || ` ${words(x.name).join(" ")} `.includes(` for ${words(m.name).join(" ")} `)) return false;
    const claims = /\b(fork|continu|reupload|re-upload|updated|fixed|fix|patched|revived|maintained|unofficial|redux|remake|successor)/i.test(`${x.name} ${x.summary}`);
    const k = normName(x.name);
    return claims && (k === n || k.includes(n) || similarity(x.name, m.name) > 0.8);
  }).slice(0, 5);
}
