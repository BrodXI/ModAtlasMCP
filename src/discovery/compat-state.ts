import type { ModRecord, VersionRecord } from "../types.ts";

/** "unknown" is its own answer: it is never read as compatible, and never as grounds to exclude. */
export type CompatState = "compatible" | "incompatible" | "unknown";
export interface Want { gameVersion: string | null; loader: string | null }
export interface Compatibility {
  state: CompatState;
  /** The version and loader were each declared, but nothing yet shows one release with both. */
  pending: boolean;
  /** true/false/null for each constraint; null when not asked or not stated. */
  version: boolean | null;
  build: boolean | null;
}

/** A bare major such as Project Zomboid's "Build 42" covers 42.13, and asking for 42 accepts 42.13. "1" says nothing: every Minecraft release starts with it. */
export function declares(list: readonly string[], want: string): boolean {
  const normal = (s: string): string => s.trim().toLowerCase().replace(/^b(?:uild)?\s*(?=\d)/, "");
  const n = normal(want), major = n.split(".")[0]!;
  return list.some((v) => { const d = normal(v); return d === n || (d === major && d !== "1") || (n === major && n !== "1" && d.startsWith(`${n}.`)); });
}

/** Resource packs and shaders name the program that draws them, not a mod loader, so a mod loader never rules them out. */
const DRAWN_BY = new Set(["minecraft", "vanilla", "iris", "optifine", "canvas"]);
export const drawn = (loaders: readonly string[]): boolean => loaders.length > 0 && loaders.every((l) => DRAWN_BY.has(l));

/** Whether a declared loader list covers the one asked for. null: it might, through a compatibility layer, or nothing is stated. */
function loaderFit(loaders: readonly string[], loader: string, gameVersion: string | null): boolean | null {
  if (!loaders.length) return null;
  if (drawn(loaders)) return true;
  const have = loaders.map((l) => l.toLowerCase()), want = loader.toLowerCase();
  if (have.includes(want)) return true;
  if (want === "quilt" && have.includes("fabric")) return null;
  if (want === "neoforge" && gameVersion === "1.20.1" && have.includes("forge")) return null;
  return false;
}

/** Versions read out of titles, and partial third-party file lists, can show support but cannot rule it out. */
const complete = (m: ModRecord): boolean => m.provider !== "gta5mods" && m.extra.discoveryCoverage !== "partial" && m.extra.discoveryCoverage !== "stale";

/** `verified` is a provider's answer to "is there one release with both?"; null or undefined means it was not settled. */
export function compatibility(m: ModRecord, want: Want, verified?: boolean | null): Compatibility {
  const { gameVersion, loader } = want;
  let version: boolean | null = null, build: boolean | null = null;
  if (gameVersion && m.gameVersions.length) version = declares(m.gameVersions, gameVersion) ? true : complete(m) ? false : null;
  if (loader) {
    // Datapacks run under any loader, so a loader list without this one does not rule the project out.
    const datapack = m.loaders.includes("datapack") || m.tags.includes("datapack");
    build = m.kind === "resource" ? true : loaderFit(m.loaders, loader, gameVersion);
    if (build === false && (datapack || !complete(m))) build = null;
  }
  const out = (state: CompatState, pending = false): Compatibility => ({ state, pending, version, build });
  if (!gameVersion && !loader) return out("unknown");
  if (version === false || build === false) return out("incompatible");
  if (!gameVersion) return out(build ? "compatible" : "unknown");
  if (!loader) return out(version ? "compatible" : "unknown");
  if (verified === true) return out("compatible");
  if (verified === false) return out("incompatible");
  const pairs = m.extra.compatibilityPairs;
  if (Array.isArray(pairs) && pairs.some((p: unknown) => !!p && typeof p === "object"
    && "gameVersion" in p && typeof p.gameVersion === "string" && declares([p.gameVersion], gameVersion)
    && "loader" in p && typeof p.loader === "string" && p.loader.toLowerCase() === loader.toLowerCase())) return out("compatible");
  // With one game version and one loader across every release, there is nothing left to combine wrongly.
  if (version && build && (m.kind === "resource" || (m.gameVersions.length === 1 && m.loaders.length === 1))) return out("compatible");
  return out("unknown", version === true || build === true);
}

/** The same question about one release. false: it is ruled out; null: it does not say. */
export function releaseState(v: VersionRecord, want: Want): boolean | null {
  const g = !want.gameVersion ? true : v.gameVersions.length ? declares(v.gameVersions, want.gameVersion) : null;
  const l = !want.loader || v.loaders.includes("datapack") ? true : loaderFit(v.loaders, want.loader, want.gameVersion);
  return g === false || l === false ? false : g === null || l === null ? null : true;
}

export const targetName = (want: Want): string => [want.gameVersion, want.loader].filter(Boolean).join(" ");
