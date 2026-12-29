import { gameByKey, type GameDef } from "../games.ts";
import { store } from "../db.ts";
import { expandCollection, workshopId } from "../providers/steam.ts";
import { ProviderError } from "../types.ts";
import { verdict } from "../analysis/compat.ts";
import { quietFor } from "../util/http.ts";
import { uniq } from "../util/pool.ts";
import { checkEntries, resolveEntries } from "./build.ts";
import type { ImportOptions, Importer } from "./import.ts";
import { newPackId, savePack, type Pack } from "./model.ts";

/**
 * Measured 2026-12-29 without a key: Steam refused item pages after 20 reads, and the next 20 were accepted about ten minutes later.
 * A short wait is worth it; a long one is not, so the import saves what it has and a later import continues.
 */
export const patience = { pauseMs: 65_000, rounds: 3, longestMs: 120_000 };
const pause = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((ok, fail) => {
  const stop = (): void => { clearTimeout(t); fail(signal!.reason); };
  const t = setTimeout(() => { signal?.removeEventListener("abort", stop); ok(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});
/** Repeats a read that left gaps, or was refused outright, for as long as rounds make progress. Answers already read come from the cache. */
async function complete<T>(read: () => Promise<T>, gaps: (r: T) => number, note: (why: string) => void, signal?: AbortSignal): Promise<T> {
  let best: { r: T; left: number } | null = null;
  for (let round = 0, stalled = 0; ; round++) {
    if (round && !best) stalled++;
    try {
      const r = await read(), left = gaps(r);
      stalled = !best || left < best.left ? 0 : stalled + 1;
      best = { r, left };
      if (!left || stalled >= 2 || round >= patience.rounds) return r;
      note(`${left} unread`);
    } catch (e) {
      if (!(e instanceof ProviderError && e.kind === "rate_limit") || round >= patience.rounds) { if (best) return best.r; throw e; }
      note("request refused");
    }
    // Asking during the quiet period fails without reaching Steam, so wait until it ends, or stop if that is far off.
    const quiet = quietFor("steamcommunity.com");
    if (quiet > patience.longestMs) { if (best) return best.r; throw new ProviderError("rate_limit", `Steam asked for fewer requests; try the import again in ${Math.ceil(quiet / 60_000)} minutes`); }
    await pause(Math.max(patience.pauseMs * 2 ** stalled, quiet + 1000), signal);
  }
}
const list = (l: string[], n = 12): string => l.slice(0, n).join(", ") + (l.length > n ? ` and ${l.length - n} more` : "");

/** Games Mod Atlas has no entry for still have a Workshop. This remembers enough for later pack actions to find them. */
function workshopGame(key: string | null): GameDef | null {
  const known = gameByKey(key), app = /^steam-(\d+)$/.exec(key ?? "")?.[1];
  if (known || !app) return known;
  const def: GameDef = { key: key!, name: `Steam app ${app}`, aliases: [], ids: { steam: app }, engine: "other", loaders: [], defaultLoader: null, exports: ["universal"], packFrom: ["steam"], basePackages: [], vocabulary: [], notes: ["Mod Atlas has no dedicated adapter for this game; exports use the universal manifest."] };
  // Saved packs look a game up by key; tools that take a typed name drop the punctuation.
  for (const k of [def.key, `steam${app}`]) store().setKv(`game:${k}`, def);
  return def;
}
/** Saves a Workshop collection as a pack: linked collections opened, every required item added, and every gap named. */
export async function importCollection(source: string, o: ImportOptions = {}): Promise<Pack> {
  const say = o.onProgress ?? (() => undefined), ctx = o.signal ? { signal: o.signal } : {};
  say("reading the collection");
  const c = await complete(() => expandCollection(source, ctx), (x) => x.missing.filter((m) => m.state === "unread").length, (why) => say(`waiting for Steam to answer again (items: ${why})`), o.signal);
  if (!c.items.length) throw new Error(`${c.name} has no publicly available items`);
  const game = workshopGame(c.game);
  if (!game) throw new Error(`could not tell which game ${c.name} is for`);
  const changes: string[] = [];
  const mine = c.items.filter((i) => i.mod.game === c.game), other = c.items.filter((i) => i.mod.game !== c.game);
  if (other.length) changes.push(`left out ${other.length} item(s) made for another game: ${list(other.map((i) => i.mod.name))}`);
  for (const state of ["unavailable", "unread"] as const) {
    const l = c.missing.filter((m) => m.state === state);
    if (l.length) changes.push(`${l.length} listed item(s) ${state === "unavailable" ? "are not publicly available any more" : "could not be checked"}: ${list(l.map((m) => (m.name ? `${m.name} (steam:${m.id})` : `steam:${m.id}`)))}`);
  }
  if (c.collections.length > 1) changes.push(`opened ${c.collections.length - 1} linked collection(s): ${list(c.collections.slice(1).map((x) => `${x.name} (${x.items} items)`))}`);
  if (c.repeats) changes.push(`${c.repeats} repeated listing(s) counted once`);
  for (const p of c.cycles) changes.push(`collections link in a circle: ${p.map((id) => c.collections.find((x) => x.id === id)?.name ?? id).join(" > ")}`);
  changes.push(...c.notes);
  // Only a build that every tagged item declares, and only if there is exactly one, says what the set is for.
  const tagged = mine.filter((i) => i.mod.gameVersions.length).map((i) => i.mod.gameVersions);
  const shared = uniq(tagged.flat()).filter((v) => tagged.every((t) => t.includes(v)));
  const gameVersion = shared.length === 1 ? shared[0]! : null;
  if (tagged.length && !gameVersion) changes.push(shared.length ? `every tagged item supports builds ${shared.join(" and ")}; no build was chosen` : "no single game build is declared by every tagged item");

  const label = new Map(c.collections.map((x) => [x.id, x.name]));
  const opts = { game, gameVersion, loader: null, ...ctx };
  const roots = mine.map((i) => ({ uid: i.mod.uid, role: "pick" as const, category: label.get(i.via) ?? c.name }));
  const r = await complete(() => resolveEntries(roots, { ...opts, onProgress: say }), (x) => [...x.versions.values()].filter((v) => v.unread).length, (why) => say(`waiting for Steam to answer again (requirement lists: ${why})`), o.signal);
  const unread = [...r.versions.values()].filter((v) => v.unread).length;
  if (unread) changes.push(`${unread} item(s) have requirements that could not be read because Steam limits page reads; import again in about ten minutes to continue`);
  for (const d of r.dropped) changes.push(`could not keep ${r.mods.get(d.uid)?.name ?? mine.find((i) => i.mod.uid === d.uid)?.mod.name ?? d.uid}: ${d.reason}`);
  const added = r.entries.filter((e) => e.role === "dependency");
  if (added.length) changes.push(`added ${added.length} required item(s) the collection does not list: ${list(added.map((e) => e.name))}`);
  say("checking the set");
  const check = await checkEntries(r, { ...opts, onProgress: say });
  return savePack({
    id: newPackId(), name: c.name.slice(0, 80), game: game.key, gameVersion, loader: null, loaderVersion: null, experience: `Imported from the Workshop collection ${c.name}${c.author ? ` by ${c.author}` : ""}: ${c.url}`, createdAt: new Date().toISOString(), updatedAt: "",
    entries: r.entries, findings: check.findings, verdict: verdict(check.items, check.findings), changes, alternatives: {}, external: r.external, shortfall: null, exclude: [],
  });
}
export const workshopImporter: Importer = { label: "Workshop collection URL or ID", accepts: (s) => workshopId(s) !== null, run: importCollection };
