import type { GameDef } from "../games.ts";
import type { ModRecord, ProviderId, VersionRecord } from "../types.ts";
import { parseUid } from "../providers/index.ts";
import { store } from "../db.ts";
import { mapPool } from "../util/pool.ts";
import { isStop, normName, splitName, stem, words } from "../util/text.ts";
import { identityEvidence as evidence, mirrored, projectRepo, authorId as authorKey, attributionSignal } from "./evidence.ts";
import { compareVersions } from "../util/version.ts";
import { compatibility, releaseState, targetName, type Want } from "./compat-state.ts";
import { relevance } from "./rank.ts";
import { parseRequest, themeWords } from "./concepts.ts";
import { enrich, searchMods, successors, type ProviderReport, type Ranked } from "./search.ts";

/** "Is there something better, and where should I get it?" for one mod. */
export interface Target { game: GameDef; gameVersion?: string | null; loader?: string | null; signal?: AbortSignal }

export interface Listing {
  mod: ModRecord;
  /** Why we believe this is the same mod. */
  same: string;
  status: "likely original" | "same author" | "linked source" | "other uploader" | "probable copy" | "unverified origin" | "self-described unofficial";
  version: VersionRecord | null;
  /** Newest upload of any kind, when it differs from the one that fits. */
  newest: string | null;
  fits: boolean | null;
  direct: boolean; verified: boolean; deps: boolean;
  problem: string | null;
}
export interface Sources { listings: Listing[]; best: Listing | null; reason: string; namesakes: ModRecord[]; reports: ProviderReport[] }

/** "Mimics [v2] (Fabric)" and "Mimics" are the same name; loader and version tags are packaging. */
const bare = (s: string): string => normName(s.replace(/[[(【][^\])】]*[\])】]/g, " ").replace(/\b(fabric|forge|neoforge|quilt|port|refabricated|bepinex)\b/gi, " ").replace(/\bv?\d+(\.\d+)+\w*/g, " ")) || normName(s);
const repoOwner = (r: ModRecord): string => authorKey(/^https?:\/\/[^/]+\/([^/]+)\//.exec(r.sourceUrl ?? "")?.[1] ?? "");
const authors = (m: ModRecord): string => authorKey(m.author ?? "");

const PORT = /\b(re-?fabricated|(fabric|forge|neoforge|quilt|unofficial) (port|version|edition)|port (of|for|to))\b|[[(](fabric|forge|neoforge|quilt)[\])]/i;
const REPO = new Set<ProviderId>(["github", "gitlab"]);
/** Ordered questions; the first one that separates two listings decides. Popularity is deliberately absent. */
const RULES: [string, (l: Listing) => number][] = [
  ["the other is a copy uploaded by someone else", (l) => (l.status === "probable copy" || l.status === "self-described unofficial" ? 0 : 1)],
  ["the listing is not deprecated", (l) => (l.mod.deprecated ? 0 : 1)],
  ["the other is only source code", (l) => (REPO.has(l.mod.provider) && !l.version?.files.length ? 0 : 1)],
  ["it has a version for your setup", (l) => (l.fits === true ? 2 : l.fits === null ? 1 : 0)],
  ["it comes from the original author", (l) => (l.status === "likely original" || l.status === "same author" ? 1 : 0)],
];
const CONVENIENCE: [string, (l: Listing) => number][] = [
  ["it publishes checksums, so the download can be verified", (l) => Number(l.verified)],
  ["it lists dependencies a mod manager can install", (l) => Number(l.deps)],
  ["it allows direct downloads", (l) => Number(l.direct)],
];
const when = (l: Listing): number => Date.parse(l.version?.publishedAt ?? l.mod.updatedAt ?? "") || 0;
const clean = (v: string): string | null => /(?:^|[^\d])(\d+(?:\.\d+)+)/.exec(v.replace(/(?:mc|minecraft)?1\.(1\d|2\d)(\.\d+)?/gi, (m, _a, _b, at: number, all: string) => (all.trim() === m ? m : " ")))?.[1] ?? null;
/** >0 when a is newer. Version numbers decide when both sites use them and the dates agree; otherwise upload dates more than a week apart do. */
function newer(a: Listing, b: Listing): number {
  const x = a.version && clean(a.version.version), y = b.version && clean(b.version.version);
  const d = when(a) - when(b);
  // Sites number uploads differently, so a higher number on a clearly older upload is not a newer version.
  if (x && y) { const c = compareVersions(x, y); return c && when(a) && when(b) && Math.sign(c) !== Math.sign(d) && Math.abs(d) > 30 * 864e5 ? d : c; }
  return when(a) && when(b) && Math.abs(d) > 7 * 864e5 ? d : 0;
}
export function rankListings(l: Listing[], home: readonly string[]): { order: Listing[]; reason: string } {
  const decide = (a: Listing, b: Listing): [number, string] => {
    for (const [why, f] of RULES) if (f(a) !== f(b)) return [f(a) - f(b), why];
    const n = newer(a, b);
    if (n) return [n, "it has the newer version"];
    for (const [why, f] of CONVENIENCE) if (f(a) !== f(b)) return [f(a) - f(b), why];
    const h = (x: Listing): number => Number(home.includes(x.mod.provider));
    if (h(a) !== h(b)) return [h(a) - h(b), "this game's mod managers install from it"];
    return [when(a) - when(b), "the listings are otherwise equal"];
  };
  const order = [...l].sort((a, b) => -decide(a, b)[0]);
  return { order, reason: order.length > 1 ? decide(order[0]!, order[1]!)[1] : "it is the only listing found" };
}

/** Finds every provider that carries this mod, reads each listing's versions and picks one. */
export async function compareSources(m: ModRecord, o: Target): Promise<Sources> {
  const r = await searchMods({ query: m.name.replace(/[[(【][^\])】]*[\])】]/g, " ").trim() || m.name, game: o.game, mode: "exact", deadlineMs: 10_000, ...(o.signal ? { signal: o.signal } : {}) });
  const key = bare(m.name);
  const pool = new Map<string, ModRecord>([[m.uid, m]]);
  const add = (x: ModRecord | null): void => { if (x && x.game === m.game && !pool.has(x.uid) && (bare(x.name) === key || normName(x.name) === normName(m.name) || mirrored(m, x))) pool.set(x.uid, x); };
  for (const q of r.results) { add(q.mod); for (const other of q.listings ?? []) add(other); for (const u of q.alsoOn) if (!/^(curseforge|modio):/.test(u)) add(store().getMod(u)); }
  for (const x of store().sameName(m.name, m.game)) if (x.provider !== "curseforge" && x.provider !== "modio") add(x);
  const full = await enrich([...pool.values()].slice(0, 16), o.signal, 10_000);
  const read = full.find((x) => x.uid === m.uid)!;
  // Some project pages name no author although the search does.
  const me = read.author ? read : { ...read, author: r.results.flatMap((q) => [q.mod, ...(q.listings ?? [])]).find((x) => x.uid === m.uid)?.author ?? null };
  const kin: { mod: ModRecord; same: string; strong: boolean }[] = [{ mod: me, same: "the listing you asked about", strong: true }];
  let left = full.filter((x) => x.uid !== m.uid);
  // Evidence can chain: A links to B, and B shares a repository with C.
  for (let grew = true; grew; ) {
    grew = false;
    for (const x of left) {
      const e = kin.filter((k) => k.strong).map((k) => evidence(k.mod, x)).sort((p, q) => Number(q?.strong ?? 0) - Number(p?.strong ?? 0))[0];
      if (e) { kin.push({ mod: x, same: e.same, strong: e.strong }); left = left.filter((y) => y !== x); grew = true; break; }
    }
  }
  const dated = kin.filter((k) => k.mod.createdAt && !REPO.has(k.mod.provider)).sort((a, b) => a.mod.createdAt!.localeCompare(b.mod.createdAt!));
  // The author who owns the repository made it; failing that, the earliest upload is the best guess.
  const made = dated.filter((k) => !PORT.test(`${k.mod.name}. ${k.mod.summary}`));
  const first = (dated.find((k) => repoOwner(k.mod) && repoOwner(k.mod) === authors(k.mod)) ?? made[0] ?? dated[0])?.mod ?? me;
  const listings = await mapPool(kin, 5, async ({ mod, same, strong }): Promise<Listing> => {
    const { provider, id } = parseUid(mod.uid);
    let vs: VersionRecord[] = [], problem: string | null = null;
    try { vs = await provider.versions(id, o.signal ? { signal: o.signal } : {}); } catch (e) { o.signal?.throwIfAborted(); problem = (e as Error).message; }
    const ld = o.game.key === "minecraft" ? (o.loader ?? null) : null;
    const states = (v: VersionRecord): boolean | null => releaseState(v, { gameVersion: o.gameVersion ?? null, loader: ld });
    const stable = (v: VersionRecord): boolean => v.channel === "release" || v.channel === "unknown";
    const fit = vs.find((v) => states(v) === true && stable(v)) ?? vs.find((v) => states(v) === true) ?? vs.find((v) => states(v) === null);
    const version = fit ?? vs[0] ?? null;
    const file = version?.files.find((f) => f.primary) ?? version?.files[0];
    const kindred = evidence(first, mod);
    const status: Listing["status"] = attributionSignal(mod) === "unofficial" ? "self-described unofficial"
      : mod.uid === first.uid ? (repoOwner(mod) && repoOwner(mod) === authors(mod) ? "likely original" : "unverified origin")
      : kindred?.author ? "same author" : mirrored(first, mod) ? "unverified origin" : strong && projectRepo(mod) !== null && projectRepo(mod) === projectRepo(first) ? "linked source" : REPO.has(mod.provider) && strong ? "same author" : "other uploader";
    return { mod, same, status, version, newest: vs[0] && version && vs[0].id !== version.id ? vs[0].version : null, // A history that was only partly read cannot show that no release fits.
      fits: o.gameVersion || ld ? (!version || (states(version) === false && vs.some((v) => "historyCoverage" in v)) ? null : states(version)) : null, direct: !!file?.url && !["nexus", "moddb", "gta5mods"].includes(mod.provider), verified: !!file && Object.keys(file.hashes).length > 0, deps: !!version && !version.unread && ["thunderstore", "modrinth", "curseforge", "steam", "modio"].includes(mod.provider), problem };
  });
  const { order, reason } = rankListings(listings, o.game.packFrom);
  return { listings: order, best: order[0] ?? null, reason, namesakes: left, reports: r.providers };
}

export interface Better {
  purpose: string;
  /** Why the mod itself is a poor choice here, or null when it is fine. */
  blocked: string | null;
  /** Continuations of the same mod that are alive and not ruled out for the target. */
  successors: ModRecord[];
  better: { r: Ranked; why: string[] }[];
  close: Ranked[];
  /** Mods that extend this one instead of replacing it. */
  addons: ModRecord[];
  judged: boolean;
  reports: ProviderReport[];
}
const GOALS = new Set(["performance", "quality of life", "survival", "realism", "immersion", "exploration", "persistent world"]);
/** Words any description of that kind uses, which say nothing about how a mod works. */
const FLUFF = new Set("replacement replace engine system greatly improve improves high better fast faster fastest micro rate frame reduce reduces client server side available compatible neoforge fabric forge quilt optimization make makes game player".split(" ").map(stem));
const age = (m: ModRecord): number => (m.updatedAt ? (Date.now() - Date.parse(m.updatedAt)) / 864e5 : NaN);
/**
 * Looks for mods that do the same job. "Better" needs a hard reason (the mod is dead, does not fit, or has been left behind);
 * a slightly higher score is reported as similar, because a score cannot show that one mod is more fun than another.
 */
export async function findBetter(mod: ModRecord, o: Target & { purpose?: string; unfit?: boolean }): Promise<Better> {
  const [got] = await enrich([mod], o.signal);
  const m = got!;
  const want: Want = { gameVersion: o.gameVersion ?? null, loader: o.game.key === "minecraft" ? (o.loader ?? null) : null };
  const declared = compatibility(m, want);
  const blocked = REPO.has(m.provider) && !(store().getVersions(m.uid)?.[0]?.files.length) ? "only found as source code, with no installable file seen" : m.deprecated ? "discontinued" : declared.version === false ? `not declared for ${o.game.name} ${o.gameVersion}` : o.unfit || declared.state === "incompatible" ? `without a release for ${o.game.name} ${targetName(want)}` : null;
  const text = `${splitName(m.name)}. ${m.summary.slice(0, 300)}`;
  const known = parseRequest(o.purpose ?? text, o.game).groups.filter((g) => g.source === "expanded" && g.weight === 1).map((g) => g.name);
  const vocab = new Set([...words(o.game.name), ...o.game.vocabulary].map(stem));
  const own = new Set(words(m.name).map(stem));
  const telling = words(m.summary.slice(0, 300)).filter((w) => w.length > 3 && !isStop(w) && !own.has(stem(w)) && !vocab.has(stem(w))).slice(0, 10).join(" ");
  const restricted = m.provider === "curseforge" || m.provider === "modio";
  // Don't copy restricted description passages into third-party searches or embedding storage.
  const purpose = o.purpose ?? ((restricted ? known.slice(0,4) : [...known.slice(0, 4), telling]).filter(Boolean).join(", ") || m.name);
  const r = await searchMods({ query: purpose, game: o.game, mode: "search", allowEmbeddings: !restricted, gameVersion: o.gameVersion ?? null, loader: o.loader ?? null, enrich: 0, deadlineMs: 6000, ...(m.kind === "library" ? { kinds: ["library", "mod"] } : {}), ...(o.signal ? { signal: o.signal } : {}) });
  // Same job = the texts share the words that are rare among everything the search returned, not just any words.
  const bag = (x: ModRecord): Set<string> => new Set(words(`${splitName(x.name)} ${x.summary.slice(0, 400)} ${x.tags.join(" ")}`).filter((w) => w.length > 2 && !isStop(w)).map(stem).filter((w) => !vocab.has(w)));
  const bags = new Map(r.results.map((x) => [x.mod.uid, bag(x.mod)]));
  const df = new Map<string, number>();
  for (const b of bags.values()) for (const w of b) df.set(w, (df.get(w) ?? 0) + 1);
  const w8 = (w: string): number => Math.log((bags.size + 1) / ((df.get(w) ?? 0) + 0.5));
  const mine = bag(m);
  if (o.purpose) for (const w of words(o.purpose)) if (!isStop(w)) mine.add(stem(w));
  const norm = (b: Set<string>): number => Math.sqrt([...b].reduce((n, w) => n + w8(w) ** 2, 0)) || 1;
  const cos = (b: Set<string>): number => [...b].reduce((n, w) => n + (mine.has(w) ? w8(w) ** 2 : 0), 0) / (norm(b) * norm(mine));
  const mineSaid = parseRequest(text, o.game).groups.filter((g) => g.source === "expanded" && g.weight === 1);
  const shares = (x: ModRecord): number => { if (!mineSaid.length) return 0; const l = relevance({ ...x, body: null }, { ...r.parsed, groups: mineSaid }, new Map()).matched.length; return l / mineSaid.length; };
  // "Performance" or "immersion" names a goal that very different mods serve. Replacing a mod described that way
  // takes a shared word about how it does it, or a background FPS limiter stands in for a rendering engine.
  const goalOnly = !o.purpose && mineSaid.length > 0 && mineSaid.every((g) => GOALS.has(g.name));
  const goal = new Set(mineSaid.flatMap((g) => themeWords(g.name).map(stem)));
  const how = goalOnly ? words(m.summary.slice(0, 300)).map(stem).filter((w) => w.length > 3 && !isStop(w) && !own.has(w) && !vocab.has(w) && !goal.has(w) && !FLUFF.has(w)) : [];
  const sameMeans = (x: ModRecord): boolean => !how.length || how.some((w) => bags.get(x.uid)!.has(w));
  const name = normName(m.name);
  const isMe = (x: ModRecord): boolean => x.uid === m.uid || (bare(x.name) === bare(m.name) && !!evidence(x, m));
  const about = (x: ModRecord): boolean => name.length >= 5 && normName(`${x.name} ${x.summary}`).includes(name);
  // "Disable X" is the opposite of an alternative to X.
  const opposite = /^\W*(disable|no|remove|without|less)\b/i;
  const seen = r.results.filter((x) => !isMe(x.mod) && !opposite.test(splitName(x.mod.name)) && !x.mod.extra.reuploadOf && x.score.factors.compatibility !== 0);
  const next = successors(m).filter((s) => !s.deprecated && !isMe(s) && !REPO.has(s.provider) && compatibility(s, want).state !== "incompatible").sort((a, b) => Number(b.gameVersions.length > 0 && !!o.gameVersion) - Number(a.gameVersions.length > 0 && !!o.gameVersion) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  // When the mod itself is out, whatever mentions it may well be what people moved to.
  const addons = blocked ? [] : seen.filter((x) => about(x.mod) && !next.some((s) => s.uid === x.mod.uid)).map((x) => x.mod);
  const rivals = seen.filter((x) => (blocked || !about(x.mod)) && !(blocked && age(x.mod) > 540) && !next.some((s) => s.uid === x.mod.uid) && !REPO.has(x.mod.provider) && sameMeans(x.mod)).map((x) => ({ x, sim: cos(bags.get(x.mod.uid)!), part: shares(x.mod) })).filter((q) => q.sim >= 0.1 && q.sim + q.part * 0.25 >= 0.27).sort((a, b) => b.sim + b.part * 0.25 - (a.sim + a.part * 0.25)).slice(0, 8);
  const better: Better["better"] = [], close: Ranked[] = [];
  for (const { x, sim } of rivals) {
    const why: string[] = [];
    if (blocked) why.push(`${m.name} is ${blocked}`);
    else if (sim >= 0.22 && age(m) > 540 && age(x.mod) < 180) why.push(`${m.name} was last updated ${m.updatedAt!.slice(0, 10)}, this one ${x.mod.updatedAt!.slice(0, 10)}`);
    if (why.length) better.push({ r: x, why }); else close.push(x);
  }
  return { purpose, blocked, successors: next.slice(0, 4), better: better.slice(0, 4), close: close.slice(0, 5), addons: addons.slice(0, 4), judged: rivals.length > 0, reports: r.providers };
}
/** The whole chain. Sources come first: a listing that works elsewhere is a better answer than a different mod. */
export async function bestOption(m: ModRecord, o: Target & { purpose?: string }): Promise<{ sources: Sources; better: Better }> {
  const sources = await compareSources(m, o);
  const b = sources.best;
  const subject = b && b.fits !== false && !REPO.has(b.mod.provider) ? b.mod : m;
  return { sources, better: await findBetter(b?.fits ? { ...subject, gameVersions: [], loaders: [] } : subject, { ...o, unfit: b?.fits === false }) };
}
