import type { GameDef } from "../games.ts";
import { PROVIDERS, parseUid } from "../providers/index.ts";
import { modrinthProjects } from "../providers/modrinth.ts";
import { flattenCollections, workshopLookup } from "../providers/steam.ts";
import { store } from "../db.ts";
import type { ModRecord, VersionRecord } from "../types.ts";
import { analyse, drawn, verdict, type Finding, type Item } from "../analysis/compat.ts";
import { inspectUrl } from "../analysis/inspect.ts";
import { allowedDownload } from "../analysis/zip.ts";
import { parseRequest } from "../discovery/concepts.ts";
import { declares, relevance } from "../discovery/rank.ts";
import { enrich, searchMods, type Ranked } from "../discovery/search.ts";
import { getJson } from "../util/http.ts";
import { log } from "../util/log.ts";
import { mapPool, uniq } from "../util/pool.ts";
import { isStop, jaccard, normName, splitName, stem, words } from "../util/text.ts";
import { loadConfig } from "../config.ts";
import { loadOrder, solve, type Root } from "./solver.ts";
import { newPackId, savePack, type Pack, type PackEntry } from "./model.ts";

export interface BuildOptions {
  game: GameDef; name: string; experience: string;
  size: number;
  gameVersion?: string | null; loader?: string | null; loaderVersion?: string | null;
  categories?: { name: string; concepts?: string[]; share?: number }[];
  /** Mods the user insists on. Never dropped silently. */
  include?: string[]; exclude?: string[]; providers?: string[];
  minDownloads?: number; foundation?: boolean;
  /** Read archives to check real dependency and conflict metadata. */
  verify?: boolean;
  signal?: AbortSignal; onProgress?: (note: string, done?: number, total?: number) => void;
}

/** Whole-game systems where a second one fights the first. One per pack unless the user asks for more. */
const EXCLUSIVE: [string, RegExp][] = [
  ["temperature system", /\b(body temperature|thermoregulation|hypothermia|homeostatic)\b|\btemperature\b.{0,40}\b(system|mechanics?|survival|overhaul|thirst|matters?|management)\b|\b(adds?|realistic|real|environmental)\b.{0,25}\btemperatures?\b|\b(freez|cold).{0,30}\b(survival|to death|mechanic)|\btemperature mod\b/i],
  ["thirst system", /\b(thirst|hydration)\b.{0,25}\b(system|bar|mechanics?|meter)\b|\badds? thirst|\bhunger ?and ?thirst\b/i],
  ["season system", /\bseasons\b.{0,40}\b(mod|system|cycle|overhaul)\b|\b(adds?|dynamic|immersive|serene|four|4|realistic)\b.{0,20}\bseasons\b/i],
  ["sanity system", /\b(in)?sanity\b.{0,30}\b(system|mechanics?|meter|overhaul|drains?|debuffs?|mod)\b|\binsanitymod\b|^(in)?sanity\b/i],
  ["weather overhaul", /\b(dynamic|improved|realistic|overhauls?|new|extreme|better|custom)\b[^.]{0,30}\bweather\b|\bweather\b[^.]{0,20}\b(overhaul|engine|system|conditions|effects|events)\b/i],
  ["precipitation visuals", /\b(rain|snow|precipitation)\b[^.]{0,40}\bparticles?\b|\bparticles?\b[^.]{0,40}\b(rain|snow|weather)\b/i],
  ["snow build-up", /\bsnow\b[^.]{0,40}\b(accumulat|layers|pile|build)|\baccumulat\w*[^.]{0,30}\bsnow/i],
  ["minimap", /\bmini-?map\b|\bworld map\b/i], ["food spoilage", /\bspoil(age|s|ing)\b|\bfood (rot|decay)/i], ["nutrition system", /\b(nutrition|diet)\b/i],
  ["ragdoll system", /\bragdoll (system|overhaul|physics)\b|\beuphoria\b/i], ["NPC AI overhaul", /\b(npc|enemy|combat) ai (overhaul|rework)\b/i],
  ["voice mimicry", /\bvoices?\b.{0,60}\b(mimic|cop(y|ies)|imitat)|\b(mimic|imitat|cop(y|ies))\w*\b.{0,60}\b(voices?|speech|walkie)/i],
  ["storage network", /\bstorage network|digital storage\b/i], ["recipe viewer", /\brecipe viewer\b/i], ["renderer", /\b(rendering engine|renderer) replacement\b/i],
];
/** Interfaces and patches for a system are companions to it, not a second copy. */
const COMPANION = /\b(hud|compat|compatibility|patch|add-?on|display|gauge|indicator|tooltips?|icons?|bridge|integration|for (serene|sun ?helm|frostfall|campfire|tough))\b/i;
/** "Cobblemon UI Tweaks" is about Cobblemon even when it does not declare it. Returns that parent mod, if there is one. */
function parentOf(m: ModRecord): ModRecord | null {
  const ws = splitName(m.name).trim().split(/[\s:|\]\-]+/);
  for (let n = Math.min(3, ws.length - 1); n > 0; n--) {
    const name = ws.slice(0, n).join(" ").replace(/^\[/, "");
    if (name.length < 5) continue;
    // Generic first words ("Better", "Immersive") are mods too, so the text must refer back to the parent.
    const p = store().sameName(name, m.game).find((x) => x.uid !== m.uid && x.provider === m.provider && x.kind !== "library" && (x.downloads ?? 0) > 3e5 && x.author !== m.author);
    if (p && new RegExp(`\\b(for|to|of|with|requires?|addon)\\s+(the\\s+)?${name.replace(/[^\w ]/g, ".")}`, "i").test(m.summary)) return p;
  }
  return null;
}
/** Tags that mark a mod as content in its own right, as opposed to a helper other mods lean on. */
const CONTENT = /^(adventure|mobs|magic|technology|equipment|worldgen|food|minigame|economy|cursed|monsters|moons|items|scrap|weather|interiors|suits|weapons|creatures|enemies|maps|npcs?|vehicles)$/i;
const systems = (m: ModRecord): string[] => COMPANION.test(m.name) ? [] : EXCLUSIVE.filter(([, re]) => re.test(`${m.name}. ${m.summary}`)).map(([n]) => n);
const sig = (m: ModRecord): Set<string> => new Set(words(`${m.name} ${m.summary}`).filter((w) => !isStop(w)).map(stem));

/** The instance folder a release belongs in when it is not a mod. */
export const contentFolder = (v: VersionRecord): "resourcepacks" | "shaderpacks" | null => (!drawn(v.loaders) ? null : v.loaders.includes("minecraft") ? "resourcepacks" : "shaderpacks");
/** Versions usable for the target, best first: stable releases beat newer betas, then newest wins. */
export function usableVersions(v: readonly VersionRecord[], gameVersion: string | null, loader: string | null): VersionRecord[] {
  const chan = { release: 0, unknown: 0, beta: 1, alpha: 2 };
  return v.filter((x) => (!gameVersion || !x.gameVersions.length || declares(x.gameVersions, gameVersion)) && (!loader || !x.loaders.length || drawn(x.loaders) || x.loaders.includes(loader) || (loader === "quilt" && x.loaders.includes("fabric"))))
    .map((x, i) => ({ x, i })).sort((a, b) => chan[a.x.channel] - chan[b.x.channel] || (loader === "quilt" ? Number(b.x.loaders.includes("quilt")) - Number(a.x.loaders.includes("quilt")) : 0) || a.i - b.i).map((e) => e.x);
}
const versionsOf = async (uid: string, signal?: AbortSignal): Promise<VersionRecord[]> => {
  const { provider, id } = parseUid(uid);
  return provider.versions(id, signal ? { signal } : {});
};
export async function latestLoader(loader: string | null, gameVersion: string | null, signal?: AbortSignal): Promise<string | null> {
  const o = { ttl: 864e5, timeout: 8000, retries: 1, ...(signal ? { signal } : {}) };
  try {
    if (loader === "fabric") return (await getJson<{ version: string; stable: boolean }[]>("https://meta.fabricmc.net/v2/versions/loader", o)).find((x) => x.stable)?.version ?? null;
    if (loader === "quilt") return (await getJson<{ version: string }[]>("https://meta.quiltmc.org/v3/versions/loader", o)).find((x) => !/beta|pre/.test(x.version))?.version ?? null;
    if (loader === "neoforge" && gameVersion) return (await getJson<{ version: string }>(`https://maven.neoforged.net/api/maven/latest/version/releases/net/neoforged/neoforge?filter=${gameVersion.replace(/^1\./, "")}.`, o)).version ?? null;
    if (loader === "forge" && gameVersion) { const p = (await getJson<{ promos: Record<string, string> }>("https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json", o)).promos; return p[`${gameVersion}-recommended`] ?? p[`${gameVersion}-latest`] ?? null; }
  } catch (e) { log("warn", "loader version lookup failed", (e as Error).message); }
  return null;
}

interface Candidate extends Ranked { category: string }
/** What may be cut to reach the size, weakest first. Each part of the request keeps its best two picks (the first
 * may yet prove incompatible) while anything else is left, or trimming by score alone empties a thinly served theme. */
export function trimmable<T extends { category: string; score: { total: number }; mod: { uid: string } }>(picked: readonly T[], needed: ReadonlySet<string>): T[] {
  const kept = new Map<string, number>(), lead = new Set<T>();
  for (const p of [...picked].sort((a, b) => b.score.total - a.score.total)) {
    const n = kept.get(p.category) ?? 0;
    if (n < 2) { lead.add(p); kept.set(p.category, n + 1); }
  }
  const spare = picked.filter((p) => !needed.has(p.mod.uid)).sort((a, b) => a.score.total - b.score.total);
  const rest = spare.filter((p) => !lead.has(p));
  return rest.length ? rest : spare;
}
type Categories = NonNullable<BuildOptions["categories"]>;
/** Concepts in the request; stray words only count when nothing recognisable was asked for. */
function themes(o: BuildOptions): ReturnType<typeof parseRequest>["groups"] {
  const all = parseRequest(o.experience, o.game).groups;
  const known = all.filter((g) => g.source === "expanded");
  return known.length ? known : all;
}
/** Broad words that describe almost any mod. They widen a request but must not steer what gets picked. */
const GENERIC = new Set(["survival", "realism", "immersion", "exploration", "persistent world"]);
/** A condition on the whole pack rather than a kind of mod. */
const CONDITION = "multiplayer and co-op";
const NO_MULTIPLAYER = /\b(no (multi-?player|mp)|(single-?player|sp) only|not? (work|compatible|support\w*)[^.]{0,20} (multi-?player|mp)|(doesn'?t|does not) (work|support)[^.]{0,20} (multi-?player|mp))\b/i;
/** Categories where wide, proven use is the best evidence available; elsewhere it is only a tie-breaker. */
const FOUNDATION = /performance|quality of life|qol|librar|fixes/i;
/** A desert house does not belong in a snow pack. Judged on the title only, so biome overhauls covering both stay. */
const SNOW = /\b(snow\w*|winter|frozen|arctic|blizzard|ice)\b/i;
const HOT = /\b(desert|jungle|tropical|savanna)\b/i;
export const offSetting = (experience: string, name: string): boolean => SNOW.test(experience) && HOT.test(name) && !SNOW.test(name);
/** Developer aids and cheats match gameplay words constantly and almost never belong in a themed pack. */
const NOISE = /\b(debug|debugging|commands?|cheats?|creative mode|developers?|template|example mod|test mod|modpack makers?|datagen|wynncraft|hypixel|weather changer|change (time|(your )?weather)|2b2t|anarchy|assistant|freecam|auto ?(clicker|totem|farm))\b/i;
const LIBRARY_NAME = /\b(lib|library|api|core|framework|loader|utils?|config)\b|(lib|api|core|utils)$/i;
function themed(o: BuildOptions): Categories {
  const all = themes(o);
  const some = all.filter((g) => g.name !== CONDITION);
  const specific = some.some((g) => !GENERIC.has(g.name));
  return (some.length ? some : all).map((g) => ({ name: g.name, concepts: [g.name], share: g.weight * (specific && GENERIC.has(g.name) ? 0.4 : 1) }));
}
function planCategories(o: BuildOptions): Categories {
  const cats: Categories = o.categories?.length ? [...o.categories] : themed(o);
  if (o.foundation !== false && o.size >= 25) {
    const extra = o.game.key === "minecraft" ? [["performance", 0.5], ["quality of life", 0.5], ["immersion", 0.5]] as const : [["quality of life", 0.4], ["performance", 0.25]] as const;
    for (const [n, s] of extra) if (!cats.some((c) => c.name.toLowerCase().includes(n))) cats.push({ name: n, concepts: [n], share: s });
  }
  return cats.slice(0, 20);
}

export async function details(uids: string[], signal?: AbortSignal): Promise<Map<string, ModRecord>> {
  const out = new Map<string, ModRecord>();
  const miss: string[] = [];
  for (const u of uids) { const m = store().getMod(u); if (m) out.set(u, m); else miss.push(u); }
  const mr = miss.filter((u) => u.startsWith("modrinth:"));
  if (mr.length) for (const m of await modrinthProjects(mr.map((u) => u.slice(9)), signal ? { signal } : {}).catch(() => [])) { out.set(m.uid, m); store().putMods([m]); }
  const ws = miss.filter((u) => u.startsWith("steam:"));
  if (ws.length > 1) for (const m of (await workshopLookup(ws.map((u) => u.slice(6)), signal ? { signal } : {}).catch(() => null))?.items.values() ?? []) { out.set(m.uid, m); store().putMods([m]); }
  await mapPool(miss.filter((u) => !out.has(u)), 6, async (u) => {
    const { provider, id } = parseUid(u);
    const m = await provider.get(id, signal ? { signal } : {}).catch(() => null);
    if (m) { out.set(u, m); store().putMods([m]); }
  });
  return out;
}

export interface Resolved { entries: PackEntry[]; dropped: { uid: string; reason: string }[]; external: Pack["external"]; versions: Map<string, VersionRecord>; mods: Map<string, ModRecord> }
/** Picks versions, pulls in dependencies and orders the result. */
export async function resolveEntries(roots: (Root & { role: PackEntry["role"]; category: string | null; ranked?: Ranked })[], o: Pick<BuildOptions, "game" | "gameVersion" | "loader" | "signal" | "onProgress">): Promise<Resolved> {
  const newest = new Map<string, string>();
  const unlisted = new Set<string>();
  const asked = new Set(roots.map((r) => r.uid));
  let read = 0;
  const sol = await solve(roots, {
    // A large imported set is a deliberate selection, not a runaway catalogue.
    maxProjects: Math.max(512, roots.length * 2),
    ...(o.signal ? { signal: o.signal } : {}),
    async candidates(uid) {
      const all = await versionsOf(uid, o.signal);
      if (all[0]) newest.set(uid, all[0].id);
      else unlisted.add(uid);
      asked.add(uid);
      o.onProgress?.("reading requirements", ++read, asked.size);
      return usableVersions(all, o.gameVersion ?? null, o.loader ?? null);
    },
  });
  // No releases listed at all says nothing about compatibility, so it must not read as a mismatch.
  for (const d of sol.dropped) if (unlisted.has(d.uid)) d.reason = "no releases are listed, so compatibility is unknown";
  const mods = await details([...sol.chosen.keys()], o.signal);
  const byRoot = new Map(roots.map((r) => [r.uid, r]));
  const deps = (u: string): string[] => sol.chosen.get(u)!.dependencies.filter((d) => d.kind === "required" && d.uid && sol.chosen.has(d.uid)).map((d) => d.uid!);
  const tier = (u: string): number => (byRoot.get(u)?.role === "base" ? 0 : mods.get(u)?.kind === "library" ? 1 : mods.get(u)?.kind === "map" ? 3 : 2);
  const order = loadOrder([...sol.chosen.keys()].sort((a, b) => tier(a) - tier(b) || a.localeCompare(b)), deps);
  const entries = order.map((uid): PackEntry => {
    const v = sol.chosen.get(uid)!, m = mods.get(uid), r = byRoot.get(uid);
    const modIds = m?.extra.modIds as string[] | undefined, maps = m?.extra.maps as string[] | undefined;
    return {
      uid, name: m?.name ?? uid, author: m?.author ?? null, provider: parseUid(uid).provider.id, url: m?.url ?? "", kind: m?.kind ?? "mod", role: r?.role ?? "dependency", category: r?.category ?? null,
      version: { id: v.id, version: v.version, publishedAt: v.publishedAt, file: v.files.find((f) => f.primary) ?? v.files[0] ?? null, latest: newest.get(uid) === v.id }, dependsOn: deps(uid), requiredBy: [...(sol.requiredBy.get(uid) ?? [])],
      clientSide: m?.clientSide ?? null, serverSide: m?.serverSide ?? null, score: r?.ranked?.score.total ?? null, confidence: r?.ranked?.score.confidence ?? null, reasons: [...(r?.ranked?.score.reasons ?? []), ...sol.diagnostics.filter((d) => d.uid === uid).map((d) => d.kind + ": " + d.detail)], ...(modIds ? { modIds } : {}), ...(maps ? { maps } : {}), ...(contentFolder(v) ? { folder: contentFolder(v)! } : {}),
    };
  });
  return { entries, dropped: sol.dropped, external: sol.external, versions: sol.chosen, mods };
}

/** Compatibility pass over a resolved set, reading archive metadata when allowed. */
export async function checkEntries(r: Pick<Resolved, "entries" | "versions" | "mods">, o: { game: GameDef; gameVersion?: string | null; loader?: string | null; loaderVersion?: string | null; verify?: boolean; patches?: boolean; signal?: AbortSignal; onProgress?: BuildOptions["onProgress"] }): Promise<{ findings: Finding[]; items: Item[] }> {
  let done = 0, unread = 0;
  const items = await mapPool(r.entries, 8, async (e): Promise<Item> => {
    const mod = r.mods.get(e.uid) ?? store().getMod(e.uid)!;
    const f = e.version.file;
    let artifact = null;
    if (o.verify !== false && f?.url && allowedDownload(f.url) && /^(modrinth|thunderstore|curseforge)$/.test(e.provider)) {
      artifact = await inspectUrl(f.url, { patches: o.patches ?? true }, o.signal).catch((err: Error) => { log("info", `inspect ${e.uid}: ${err.message}`); unread++; return null; });
      o.onProgress?.("reading archives", ++done, r.entries.length);
    }
    return { uid: e.uid, mod, version: r.versions.get(e.uid) ?? null, artifact };
  }, o.signal);
  const findings = analyse(items, o);
  if (unread) findings.push({ level: "unknown", type: "unread-archives", mods: [], detail: `${unread} archive(s) could not be read, so their metadata was not checked`, evidence: "download errors" });
  return { findings, items };
}

/** Listings often forget dependencies that the archive itself declares. Records them, so load order and subsets stay correct. */
export function linkArchives(entries: PackEntry[], items: readonly Item[]): PackEntry[] {
  const owner = new Map<string, string>();
  for (const i of items) for (const x of [...(i.artifact?.provides ?? []), ...(i.artifact?.ids ?? [])]) owner.set(x.id, i.uid);
  const by = new Map(entries.map((e) => [e.uid, e]));
  let added = false;
  for (const i of items) for (const d of i.artifact?.deps ?? []) {
    const u = d.relation === "required" ? owner.get(d.id) : undefined, me = by.get(i.uid);
    if (!u || u === i.uid || !me || me.dependsOn.includes(u)) continue;
    me.dependsOn.push(u);
    by.get(u)?.requiredBy.push(i.uid);
    added = true;
  }
  if (!added) return entries;
  return loadOrder(entries.map((e) => e.uid), (u) => by.get(u)!.dependsOn).map((u) => by.get(u)!);
}
export async function buildPack(o: BuildOptions): Promise<Pack> {
  if (o.include?.some((id) => id.startsWith("curseforge:")) || o.providers?.includes("curseforge"))
    throw new Error("CurseForge API catalog data is available for transient discovery and compatibility checks, not persisted packs. Choose another provider.");
  const say = o.onProgress ?? (() => undefined);
  const loader = o.loader ?? o.game.defaultLoader;
  // Non-Minecraft loaders are not something listings declare, so filtering on them would reject everything.
  const filterLoader = o.game.key === "minecraft" ? loader : null;
  const gameVersion = o.gameVersion ?? null;
  const changes: string[] = [];
  const exclude = [...(o.exclude ?? []), ...loadConfig().exclude];
  const loaderVersion = o.loaderVersion ?? (o.game.key === "minecraft" ? await latestLoader(loader, gameVersion, o.signal) : null);

  const cats = planCategories(o);
  if (!cats.length && !o.include?.length) throw new Error("describe the experience, or pass categories or mods to include");
  const whole = parseRequest([o.experience, ...cats.flatMap((c) => [c.name, ...(c.concepts ?? [])])].join(". "), o.game);
  const avoid = whole.avoid;
  const wants = (re: RegExp): boolean => re.test(o.experience) || cats.some((c) => re.test(c.name));
  const fits = (m: ModRecord): ReturnType<typeof relevance> => relevance(m, whole, new Map());
  const avoidPhrase = uniq(avoid.map((a) => a.why)).map((w) => ` without ${w}`).join("");
  const multiplayer = themes(o).some((g) => g.name === CONDITION);
  const minDl = o.minDownloads ?? 200;
  let searched = 0;
  // Repositories have no installable package metadata, so they are never pack entries and not worth querying.
  const from = (o.providers ?? (o.game.packFrom.length ? o.game.packFrom : Object.keys(PROVIDERS).filter((p) => p !== "github" && p !== "gitlab"))).filter((p) => p !== "curseforge");
  if (!from.length) throw new Error("No provider eligible for persistent pack discovery.");
  const lists = await mapPool(cats, 3, async (c) => {
    const r = await searchMods({ query: c.name + avoidPhrase, concepts: c.concepts?.length ? c.concepts : [c.name], game: o.game, mode: "search", gameVersion, loader: filterLoader, novelty: 0.1, adoption: FOUNDATION.test(c.name) ? 0.5 : 0.2, exclude, verify: 0, deadlineMs: 8000, providers: from, ...(o.signal ? { signal: o.signal } : {}) });
    say(`searched "${c.name}"`, ++searched, cats.length);
    const pool = r.results.filter((x) => (x.score.factors.relevance ?? 0) >= 0.4 && x.score.total >= (FOUNDATION.test(c.name) ? 50 : 58) && x.score.factors.compatibility !== 0 && !x.score.warnings.some((w) => w.startsWith("mentions")) && !x.mod.extra.reuploadOf && /^(mod|undefined)$/.test(String(x.mod.extra.projectType)) && !(multiplayer && NO_MULTIPLAYER.test(`${x.mod.name}. ${x.mod.summary}. ${x.mod.body ?? ""}`))
      && !offSetting(o.experience, x.mod.name)
      && (wants(NOISE) || !NOISE.test(`${x.mod.name}. ${x.mod.summary}`)) && (x.mod.downloads === null || x.mod.downloads >= minDl));
    // A mod that serves several parts of the experience is worth more to the pack than one that echoes a single word.
    if (!FOUNDATION.test(c.name)) for (const x of pool) x.score.total = Math.round((x.score.total + Math.min(3, Math.max(0, fits(x.mod).matched.filter((g) => !GENERIC.has(g) && g !== CONDITION).length - 1)) * 4) * 10) / 10;
    pool.sort((a, b) => b.score.total - a.score.total);
    return { cat: c, pool: pool.slice(0, Math.max(40, Math.ceil(o.size * 1.5))).map((x): Candidate => ({ ...x, category: c.name })) };
  }, o.signal);

  const include = await flattenCollections(o.include ?? [], o.signal);
  const includeMods = await details(include, o.signal);
  for (const u of include) if (!includeMods.has(u)) changes.push(`${u} was requested but could not be found`);
  const base = o.game.basePackages.map((uid): Root & { role: "base"; category: null } => ({ uid, fixed: true, role: "base", category: null }));
  const forced: { uid: string; role: PackEntry["role"]; category: string | null }[] = [...includeMods.values()].map((m) => ({ uid: m.uid, role: "pick", category: "requested" }));

  // ---- choose, balanced across categories
  const share = cats.map((c) => Math.max(0.1, c.share ?? 1));
  const picked: Candidate[] = [];
  const usedNames = new Set([...includeMods.values()].map((m) => normName(m.name)));
  const usedSystems = new Map<string, string>([...includeMods.values()].flatMap((m) => systems(m).map((s) => [s, m.name] as [string, string])));
  const alternatives: Pack["alternatives"] = {};
  const sigs = new Map<string, Set<string>>();
  const banned = new Set<string>();
  const cursor = lists.map(() => 0), count = lists.map(() => 0);
  const alt = (keep: string, c: Candidate, why: string): void => { const l = (alternatives[keep] ??= []); if (l.length < 4 && !l.some((x) => x.uid === c.mod.uid)) l.push({ uid: c.mod.uid, name: c.mod.name, why }); };
  const takeNext = (): boolean => {
    // The category furthest below its share goes next.
    const idx = lists.map((_, i) => i).filter((i) => cursor[i]! < lists[i]!.pool.length).sort((a, b) => count[a]! / share[a]! - count[b]! / share[b]!);
    for (const i of idx) {
      const l = lists[i]!;
      while (cursor[i]! < l.pool.length) {
        const c = l.pool[cursor[i]!++]!;
        if (banned.has(c.mod.uid) || usedNames.has(normName(c.mod.name)) || base.some((b) => b.uid === c.mod.uid)) continue;
        const parent = parentOf(c.mod);
        if (parent && !picked.some((p) => p.mod.uid === parent.uid) && !includeMods.has(parent.uid)) continue;
        const sys = systems(c.mod).find((s) => usedSystems.has(s));
        if (sys) { alt(usedSystems.get(sys)!, c, `also a ${sys}`); continue; }
        const s = sig(c.mod);
        const twin = picked.find((p) => jaccard(sigs.get(p.mod.uid)!, s) > 0.45);
        if (twin) { alt(twin.mod.name, c, "very similar description"); continue; }
        for (const x of systems(c.mod)) usedSystems.set(x, c.mod.name);
        usedNames.add(normName(c.mod.name));
        sigs.set(c.mod.uid, s);
        picked.push(c);
        count[i]!++;
        return true;
      }
    }
    return false;
  };

  const ro = { game: o.game, gameVersion, loader: filterLoader, ...(o.signal ? { signal: o.signal } : {}) };
  const roots = (): Parameters<typeof resolveEntries>[0] => [...base, ...forced, ...picked.map((c) => ({ uid: c.mod.uid, role: "pick" as const, category: c.category, ranked: c }))];
  const drop = (uid: string, why: string): void => {
    const i = picked.findIndex((p) => p.mod.uid === uid);
    banned.add(uid);
    if (i >= 0) {
      const [p] = picked.splice(i, 1);
      for (const x of systems(p!.mod)) if (usedSystems.get(x) === p!.mod.name) usedSystems.delete(x);
      usedNames.delete(normName(p!.mod.name));
      count[cats.findIndex((c) => c.name === p!.category)]!--;
      changes.push(`removed ${p!.mod.name}: ${why}`);
    } else {
      const f = forced.findIndex((x) => x.uid === uid);
      if (f >= 0) { forced.splice(f, 1); changes.push(`could not keep requested mod ${includeMods.get(uid)?.name ?? uid}: ${why}`); }
    }
  };
  const target = o.size;
  while (base.length + forced.length + picked.length < Math.ceil(target * 0.85) && takeNext()) { /* fill */ }
  let r: Resolved = await resolveEntries(roots(), ro);
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 16; round++) {
      o.signal?.throwIfAborted();
      for (const d of r.dropped) drop(d.uid, d.reason);
      // An add-on drags its parent in. Keep it only if the parent fits the request too.
      let strays = 0;
      for (const e of r.entries) {
        const m = r.mods.get(e.uid);
        if (e.role !== "dependency" || !m || m.kind === "library" || LIBRARY_NAME.test(m.name) || m.tags.some((t) => /librar|api/i.test(t)) || !m.tags.some((t) => CONTENT.test(t)) || fits({ ...m, body: null }).score >= 0.35) continue;
        for (const by of e.requiredBy) if (picked.some((p) => p.mod.uid === by)) { drop(by, `add-on for ${e.name}, which does not fit the request`); strays++; }
      }
      if (strays) { r = await resolveEntries(roots(), ro); }
      if (r.entries.length > target) {
        // Lowest-scoring picks go first; their dependencies follow automatically on the next resolve.
        const over = r.entries.length - target;
        const needed = new Set(r.entries.flatMap((e) => e.dependsOn));
        const spare = trimmable(picked, needed);
        const cut = spare.slice(0, Math.max(1, Math.ceil(over * 0.6)));
        if (!cut.length) break;
        for (const c of cut) drop(c.mod.uid, "trimmed to reach the requested size");
      } else {
        const want = target - r.entries.length;
        let n = 0;
        // Allow for the libraries new picks bring along.
        while (n < Math.max(1, Math.ceil(want * 0.8)) && want > 0 && takeNext()) n++;
        if (!n && !r.dropped.length && !strays) break;
      }
      say("resolving dependencies", round + 1, 16);
      r = await resolveEntries(roots(), ro);
      if (!r.dropped.length && r.entries.length === target && !strays) continue;
    }
    for (const d of r.dropped) drop(d.uid, d.reason);
  };
  say("resolving dependencies", 0, 16);
  await settle();

  // ---- verify against the archives, then repair what can be repaired
  const co = { game: o.game, gameVersion, loader: filterLoader, loaderVersion, verify: o.verify !== false, ...(o.signal ? { signal: o.signal } : {}), onProgress: say };
  let check = await checkEntries(r, co);
  for (let pass = 0; pass < 5; pass++) {
    const bad = check.findings.filter((f) => f.level === "confirmed" && f.mods.length);
    if (!bad.length) break;
    let acted = false;
    const gone = new Set<string>();
    for (const f of bad) {
      if (f.mods.some((m) => gone.has(m))) continue;
      const id = f.type === "missing-dependency" ? /requires "([^"]+)"/.exec(f.detail)?.[1] : null;
      if (id && o.game.key === "minecraft") {
        // The archive names a loader id; Modrinth slugs usually match, and the archive check afterwards confirms it.
        const m = await PROVIDERS.modrinth.get(id.replace(/_/g, "-"), o.signal ? { signal: o.signal } : {}).catch(() => null);
        if (m && !forced.some((x) => x.uid === m.uid) && !banned.has(m.uid) && !r.entries.some((e) => e.uid === m.uid)) {
          store().putMods([m]);
          includeMods.set(m.uid, m);
          forced.push({ uid: m.uid, role: "dependency", category: null });
          changes.push(`added ${m.name}: required by an archive but missing from the listing's dependencies`);
          acted = true;
          continue;
        }
      }
      // Remove the weakest requested mod behind the problem; walk up when the problem sits in a library.
      const up = (u: string, seen = new Set<string>()): string[] => { if (seen.has(u)) return []; seen.add(u); return picked.some((p) => p.mod.uid === u) || forced.some((x) => x.uid === u) ? [u] : (r.entries.find((e) => e.uid === u)?.requiredBy ?? []).flatMap((x) => up(x, seen)); };
      const score = (u: string): number => picked.find((p) => p.mod.uid === u)?.score.total ?? 1000;
      const owners = f.mods.map((m) => uniq(up(m))).filter((l) => l.length).sort((a, b) => a.reduce((n, u) => n + score(u), 0) - b.reduce((n, u) => n + score(u), 0));
      const lose = f.type === "missing-dependency" || f.type === "version-mismatch" ? uniq(up(f.mods[0]!)) : (owners[0] ?? []);
      for (const u of lose) { drop(u, f.detail); gone.add(u); acted = true; }
    }
    if (!acted) break;
    r = await resolveEntries(roots(), ro);
    await settle();
    say(`rechecking after repairs (pass ${pass + 1})`);
    check = await checkEntries(r, co);
  }

  const pack: Pack = {
    id: newPackId(), name: o.name, game: o.game.key, gameVersion, loader, loaderVersion, experience: o.experience, createdAt: new Date().toISOString(), updatedAt: "",
    entries: linkArchives(r.entries, check.items), findings: check.findings, verdict: verdict(check.items, check.findings), changes: uniq(changes), alternatives, external: r.external, exclude,
    shortfall: r.entries.length < target ? `${r.entries.length} of ${target} requested. Nothing else met the relevance, compatibility and ${minDl}-download bar, and filler was not added. Widen the categories or lower min_downloads for more.` : null,
  };
  return savePack(pack);
}

/** Providers that only ever serve the current revision. Pinning an older one would drop the mod as soon as its author updates it. */
const CURRENT_ONLY: ReadonlySet<string> = new Set(["steam"]);
/** Re-resolves a saved pack after edits, keeping every version that still fits. */
export async function editPack(p: Pack, game: GameDef, e: { add?: string[]; remove?: string[]; update?: boolean; verify?: boolean; signal?: AbortSignal; onProgress?: BuildOptions["onProgress"] }): Promise<Pack> {
  if (e.add?.some((id) => id.startsWith("curseforge:")) || p.entries.some((entry) => entry.provider === "curseforge"))
    throw new Error("This operation would persist CurseForge API metadata. The existing pack is unchanged.");
  const remove = new Set(e.remove ?? []);
  const deps = p.entries.filter((x) => remove.has(x.uid) && x.requiredBy.some((q) => !remove.has(q)));
  if (deps.length) throw new Error(`${deps.map((d) => `${d.name} is required by ${d.requiredBy.map((q) => p.entries.find((x) => x.uid === q)?.name ?? q).join(", ")}`).join("; ")}. Remove those first.`);
  const add = await flattenCollections(e.add ?? [], e.signal);
  const added = await details(add, e.signal);
  const missing = add.filter((u) => !added.has(u));
  if (missing.length) throw new Error(`not found: ${missing.join(", ")}`);
  const loader = game.key === "minecraft" ? p.loader : null;
  const keep = p.entries.filter((x) => x.role !== "dependency" && !remove.has(x.uid));
  const roots = [...keep.map((x) => ({ uid: x.uid, role: x.role, category: x.category, fixed: x.role === "base", ...(e.update || CURRENT_ONLY.has(x.provider) ? {} : { pin: x.version.id }) })), ...[...added.keys()].filter((u) => !keep.some((k) => k.uid === u)).map((uid) => ({ uid, role: "pick" as const, category: "requested" }))];
  const o = { game, gameVersion: p.gameVersion, loader, ...(e.signal ? { signal: e.signal } : {}) };
  const r = await resolveEntries(roots, o);
  const old = new Map(p.entries.map((x) => [x.uid, x]));
  const changes = [...p.changes];
  for (const x of r.entries) {
    const was = old.get(x.uid);
    if (!was) changes.push(`added ${x.name} ${x.version.version}`);
    else { if (was.version.id !== x.version.id) changes.push(`${x.name}: ${was.version.version} -> ${x.version.version}`); x.score = was.score; x.confidence = was.confidence; x.reasons = was.reasons; }
  }
  for (const x of p.entries) if (!r.entries.some((y) => y.uid === x.uid)) changes.push(`removed ${x.name}`);
  for (const d of r.dropped) changes.push(`could not keep ${old.get(d.uid)?.name ?? added.get(d.uid)?.name ?? d.uid}: ${d.reason}`);
  const c = await checkEntries(r, { ...o, loaderVersion: p.loaderVersion, verify: e.verify !== false, ...(e.onProgress ? { onProgress: e.onProgress } : {}) });
  return savePack({ ...p, entries: linkArchives(r.entries, c.items), external: r.external, findings: c.findings, verdict: verdict(c.items, c.findings), changes });
}
/** Full audit: re-reads every page as well, so incompatibilities stated in prose are included. */
export async function auditPack(p: Pack, game: GameDef, o: { signal?: AbortSignal; onProgress?: BuildOptions["onProgress"] }): Promise<Pack> {
  const mods = await details(p.entries.map((e) => e.uid), o.signal);
  o.onProgress?.("reading mod pages");
  for (const m of await enrich([...mods.values()], o.signal, 60_000)) mods.set(m.uid, m);
  const versions = new Map<string, VersionRecord>();
  await mapPool(p.entries, 8, async (e) => { const all = await versionsOf(e.uid, o.signal).catch(() => []), v = CURRENT_ONLY.has(e.provider) ? all[0] : all.find((x) => x.id === e.version.id); if (v) versions.set(e.uid, v); }, o.signal);
  const c = await checkEntries({ entries: p.entries, versions, mods }, { game, gameVersion: p.gameVersion, loader: game.key === "minecraft" ? p.loader : null, loaderVersion: p.loaderVersion, ...o });
  for (const e of p.entries) if (!versions.has(e.uid)) c.findings.push({ level: "unknown", type: "version-gone", mods: [e.uid], detail: `${e.name} ${e.version.version} is no longer listed by ${e.provider}`, evidence: "version list" });
  return savePack({ ...p, findings: c.findings, verdict: verdict(c.items, c.findings) });
}
