import type { ModRecord, VersionRecord } from "../types.ts";
import { UNAVAILABLE } from "../providers/steam.ts";
import type { GameDef } from "../games.ts";
import { declares } from "../discovery/rank.ts";
import { normName, stemmed, splitName } from "../util/text.ts";
import { meets, type Artifact } from "./inspect.ts";

/**
 * The six levels are deliberately distinct. Two mods patching the same method is only ever "overlap":
 * patches compose routinely, so it is a place to look when something breaks, not evidence that it will.
 */
export type Level = "confirmed" | "likely" | "overlap" | "declared-compatible" | "runtime-tested" | "unknown";
export interface Finding { level: Level; type: string; mods: string[]; detail: string; evidence: string }
export interface Item { uid: string; mod: ModRecord; version: VersionRecord | null; artifact: Artifact | null; body?: string | null }

/** Ids supplied by the platform itself, never by a mod in the list. */
const PLATFORM = new Set(["minecraft", "java", "fabricloader", "fabric-loader", "quilt_loader", "quilted_fabric_api_loader", "forge", "neoforge", "mixinextras", "javafml", "lowcodefml", "fml", "mixin"]);
const LOADER_IDS: Record<string, string[]> = { fabric: ["fabricloader", "fabric-loader"], quilt: ["quilt_loader", "fabricloader"], forge: ["forge"], neoforge: ["neoforge"] };

export interface CompatOptions { game: GameDef; gameVersion?: string | null; loader?: string | null; loaderVersion?: string | null; names?: (uid: string) => string }

/** Resource packs and shaders name the program that draws them, not a mod loader, so a mod loader never rules them out. */
const DRAWN_BY = new Set(["minecraft", "vanilla", "iris", "optifine", "canvas"]);
export const drawn = (loaders: readonly string[]): boolean => loaders.length > 0 && loaders.every((l) => DRAWN_BY.has(l));
export function analyse(items: readonly Item[], o: CompatOptions): Finding[] {
  const out: Finding[] = [];
  const name = (u: string): string => items.find((i) => i.uid === u)?.mod.name ?? o.names?.(u) ?? u;
  const inPack = new Map(items.map((i) => [i.uid, i]));
  const add = (level: Level, type: string, mods: string[], detail: string, evidence: string): void => { out.push({ level, type, mods, detail, evidence }); };

  // ---- provider-declared relations
  for (const i of items) {
    for (const d of i.version?.dependencies ?? []) {
      const other = d.uid ? inPack.get(d.uid) : undefined;
      if (d.kind === "incompatible" && other) add("confirmed", "declared-incompatible", [i.uid, other.uid], `${i.mod.name} declares itself incompatible with ${other.mod.name}`, `${i.mod.provider} metadata`);
      if (d.kind === "required" && d.uid && !other && !i.artifact?.ids.length) add("confirmed", "missing-dependency", [i.uid], `${i.mod.name} requires ${d.name === d.uid.split(":")[1] ? name(d.uid) : d.name} (${d.uid}), which is not in the list`, `${i.mod.provider} metadata`);
      if (d.kind === "required" && !d.uid && d.note === UNAVAILABLE) add("confirmed", "missing-dependency", [i.uid], `${i.mod.name} requires ${d.name}, which is ${UNAVAILABLE}`, i.mod.url);
      if (d.kind === "required" && other?.version && d.range && meets(other.version.version, [d.range]) === false) add("confirmed", "version-mismatch", [i.uid, other.uid], `${i.mod.name} needs ${other.mod.name} ${d.range}, but ${other.version.version} is selected`, `${i.mod.provider} metadata`);
    }
    const v = i.version;
    const gv = v?.gameVersions.length ? v.gameVersions : i.mod.gameVersions, ld = v?.loaders.length ? v.loaders : i.mod.loaders;
    if (o.gameVersion && gv.length && !declares(gv, o.gameVersion)) add("likely", "game-version", [i.uid], `${i.mod.name} does not declare ${o.game.name} ${o.gameVersion} (declares ${gv.slice(-4).join(", ")})`, "version metadata");
    if (o.loader && ld.length && !drawn(ld) && !ld.includes(o.loader) && !(o.loader === "quilt" && ld.includes("fabric"))) add("confirmed", "loader", [i.uid], `${i.mod.name} has no ${o.loader} build here (has ${ld.join(", ")})`, "version metadata");
    if (i.version?.unread) add("unknown", "dependencies-unread", [i.uid], `${i.mod.name}: its requirements could not be read this time. Check its page, or audit the pack later`, i.mod.url);
    if (i.mod.deprecated) add("unknown", "deprecated", [i.uid], `${i.mod.name} is marked deprecated or discontinued by its author, so nobody is likely to fix future breakage`, i.mod.url);
  }

  // ---- what the archives themselves declare
  const provided = new Map<string, { uid: string; version: string | null; own: boolean }[]>();
  for (const i of items) if (i.artifact) {
    for (const x of i.artifact.ids) provided.set(x.id, [...(provided.get(x.id) ?? []), { uid: i.uid, version: x.version, own: true }]);
    for (const x of i.artifact.provides) provided.set(x.id, [...(provided.get(x.id) ?? []), { uid: i.uid, version: x.version, own: false }]);
  }
  for (const [id, ps] of provided) {
    const own = [...new Set(ps.filter((p) => p.own).map((p) => p.uid))];
    if (own.length > 1) add("confirmed", "duplicate-id", own, `${own.map(name).join(" and ")} both register the id "${id}"; loaders accept only one`, "archive metadata");
  }
  const platform = (id: string): string | null | undefined => {
    if (id === "minecraft") return o.gameVersion ?? null;
    if (o.loader && LOADER_IDS[o.loader]?.includes(id)) return o.loaderVersion ?? null;
    return PLATFORM.has(id) ? null : undefined;
  };
  for (const i of items) for (const d of i.artifact?.deps ?? []) {
    const pv = platform(d.id);
    const cand = pv !== undefined ? [{ uid: "", version: pv, own: true }] : (provided.get(d.id) ?? []).filter((c) => c.uid !== i.uid || d.relation === "required");
    const want = d.ranges.join(" or ");
    if (d.relation === "required") {
      if (!cand.length) add("confirmed", "missing-dependency", [i.uid], `${i.mod.name} requires "${d.id}" ${want === "*" ? "" : want}, and nothing in the list provides it`.replace("  ", " "), "archive metadata");
      else {
        const r = cand.map((c) => meets(c.version, d.ranges));
        if (r.every((x) => x === false)) add("confirmed", "version-mismatch", [i.uid, ...cand.map((c) => c.uid).filter(Boolean)], `${i.mod.name} needs "${d.id}" ${want}, but ${cand.map((c) => c.version ?? "an unknown version").join(" / ")} is present`, "archive metadata");
        else if (!r.includes(true) && pv === undefined) add("unknown", "version-unreadable", [i.uid], `Could not compare "${d.id}" ${cand[0]!.version} against ${want}`, "archive metadata");
      }
    } else if (d.relation === "breaks" || d.relation === "conflicts") {
      for (const c of cand) {
        if (c.uid === i.uid) continue;
        const r = pv !== undefined && !c.version ? null : meets(c.version, d.ranges);
        if (r === true) add(d.relation === "breaks" ? "confirmed" : "likely", "declared-incompatible", [i.uid, c.uid].filter(Boolean), `${i.mod.name} declares that it ${d.relation === "breaks" ? "breaks with" : "conflicts with"} "${d.id}" ${want === "*" ? "" : want} (${c.version ?? "version unknown"} present)`, "archive metadata");
      }
    }
  }

  // ---- incompatibilities stated in prose
  const long = items.filter((i) => normName(i.mod.name).length >= 5);
  for (const i of items) {
    const body = i.body ?? i.mod.body;
    if (!body) continue;
    for (const s of body.split(/(?<=[.!?])\s+|\n+/)) {
      if (s.length > 400 || s.includes("?") || !/\b(incompatib|not compatible|conflicts? with|does ?n[o']t work with|breaks with|won't work with)/i.test(s) || /\b(no (known )?(conflict|incompatib)|fixed|resolved|no longer|should(n't| not)? (be )?(incompatib|conflict)|if you)/i.test(s)) continue;
      const t = stemmed(splitName(s) + " " + s);
      for (const j of long) if (j.uid !== i.uid && t.includes(` ${stemmed(splitName(j.mod.name)).trim()} `)) add("likely", "stated-incompatible", [i.uid, j.uid], `${i.mod.name}'s page says: "${s.trim().slice(0, 180)}"`, i.mod.url);
    }
  }

  // ---- shared patches, duplicate assemblies, overridden files
  const byMethod = new Map<string, { uid: string; how: string }[]>();
  for (const i of items) for (const p of i.artifact?.patches ?? []) {
    const k = `${p.target.replace(/\//g, ".")}#${p.method}`;
    const l = byMethod.get(k) ?? [];
    if (!l.some((x) => x.uid === i.uid && x.how === p.how)) l.push({ uid: i.uid, how: p.how });
    byMethod.set(k, l);
  }
  const pairs = new Map<string, { mods: string[]; methods: string[]; hard: string[] }>();
  for (const [k, l] of byMethod) {
    const uids = [...new Set(l.map((x) => x.uid))];
    if (uids.length < 2) continue;
    const over = [...new Set(l.filter((x) => x.how === "Overwrite").map((x) => x.uid))];
    for (let a = 0; a < Math.min(uids.length, 12); a++) for (let b = a + 1; b < Math.min(uids.length, 12); b++) {
      const key = [uids[a]!, uids[b]!].sort().join("|");
      const e = pairs.get(key) ?? { mods: [uids[a]!, uids[b]!], methods: [], hard: [] };
      e.methods.push(k);
      if (over.includes(uids[a]!) && over.includes(uids[b]!)) e.hard.push(k);
      pairs.set(key, e);
    }
  }
  for (const e of pairs.values()) {
    if (e.hard.length) add("likely", "double-overwrite", e.mods, `${e.mods.map(name).join(" and ")} both replace the whole body of ${e.hard[0]}${e.hard.length > 1 ? ` and ${e.hard.length - 1} more` : ""}; only one can win`, "@Overwrite in both archives");
    else if (e.methods.length >= 2) add("overlap", "shared-patches", e.mods, `${e.mods.map(name).join(" and ")} patch ${e.methods.length} of the same methods, e.g. ${e.methods.slice(0, 2).join(", ")}. This is common and usually harmless.`, "patch targets in both archives");
  }
  const asm = new Map<string, { uid: string; version: string; sha: string }[]>();
  for (const i of items) for (const x of i.artifact?.assemblies ?? []) if (x.name) asm.set(x.name, [...(asm.get(x.name) ?? []), { uid: i.uid, version: x.version, sha: x.sha }]);
  for (const [n, l] of asm) {
    const uids = [...new Set(l.map((x) => x.uid))];
    if (uids.length < 2) continue;
    const same = new Set(l.map((x) => x.sha)).size === 1;
    add(same ? "overlap" : "likely", "duplicate-assembly", uids, `${uids.map(name).join(", ")} each ship ${n}.dll (${same ? "identical copies" : [...new Set(l.map((x) => x.version))].join(" vs ")})`, "archive contents");
  }
  const files = new Map<string, string[]>();
  for (const i of items) for (const f of i.artifact?.overrides ?? []) files.set(f, [...(files.get(f) ?? []), i.uid]);
  const filePairs = new Map<string, { mods: string[]; files: string[] }>();
  for (const [f, u] of files) if (u.length > 1) { const k = u.join("|"); const e = filePairs.get(k) ?? { mods: u, files: [] }; e.files.push(f); filePairs.set(k, e); }
  for (const e of filePairs.values()) add("overlap", "file-override", e.mods, `${e.mods.map(name).join(", ")} all provide ${e.files[0]}${e.files.length > 1 ? ` and ${e.files.length - 1} more files` : ""}; load order decides which is used`, "archive contents");
  const modIds = new Map<string, string[]>();
  for (const i of items) if (i.mod.provider === "steam") for (const id of (i.mod.extra.modIds as string[] | undefined) ?? []) modIds.set(id, [...(modIds.get(id) ?? []), i.uid]);
  for (const [id, u] of modIds) if (new Set(u).size > 1) add("likely", "duplicate-id", u, `${u.map(name).join(" and ")} both list the mod id "${id}"`, "Workshop descriptions");

  const rank: Record<Level, number> = { confirmed: 0, likely: 1, unknown: 2, overlap: 3, "declared-compatible": 4, "runtime-tested": 5 };
  const seen = new Set<string>();
  return out.filter((f) => { const k = `${f.level}|${f.type}|${[...f.mods].sort().join()}|${f.type.startsWith("shared") || f.type.startsWith("declared") ? "" : f.detail}`; return !seen.has(k) && !!seen.add(k); }).sort((a, b) => rank[a.level] - rank[b.level]);
}
/** Overall label for a set, honest about how much of it was actually checkable. */
export function verdict(items: readonly Item[], f: readonly Finding[], runtimeTested = false): { level: Level; summary: string } {
  const c = (l: Level): number => f.filter((x) => x.level === l).length;
  if (c("confirmed")) return { level: "confirmed", summary: `${c("confirmed")} confirmed problem(s) from declared metadata` };
  if (c("likely")) return { level: "likely", summary: `${c("likely")} likely problem(s), none confirmed` };
  if (runtimeTested) return { level: "runtime-tested", summary: "the exact set started successfully in an isolated run; gameplay was not tested" };
  const checked = items.filter((i) => i.artifact || i.version?.gameVersions.length || i.version?.dependencies.length).length;
  if (checked < items.length * 0.6) return { level: "unknown", summary: `no problem found, but only ${checked} of ${items.length} mods publish enough metadata to check` };
  return { level: "declared-compatible", summary: `no conflict in the metadata of ${checked} of ${items.length} mods; this is not a runtime test` };
}
