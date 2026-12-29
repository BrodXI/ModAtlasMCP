import { findGame, type GameDef } from "../games.ts";
import { store } from "../db.ts";
import { loadOrder } from "../pack/solver.ts";
import { ProviderError, type VersionRecord } from "../types.ts";
import { compareVersions } from "../util/version.ts";
import { onlyArgs, type Ctx, type ReadArgs } from "./base.ts";
import { parseDependency, removedPackages, syncCatalogue, syncState } from "./thunderstore-catalogue.ts";

export const OPERATIONS = {
  dependencies: 'whole dependency tree, shared packages listed once. locator: one or more [community/]Team-Package[-1.2.3], comma separated; kind: "exact" (declared versions) or "latest"; default exact for modpacks, else latest, as r2modman installs',
  manifest: "Thunderstore modpack manifest.json fields for the same locator; query: pack name",
  versions: "complete published version history of one package (locator), newest first; limit, offset",
  changes: "what the last catalogue sync added, removed and deprecated (game)",
} as const;

/** The newest requested version that exists; if none does, the newest requested, so it is reported as missing. */
function newestPublished(all: readonly VersionRecord[], wanted: Iterable<string> | undefined): string | undefined {
  const l = [...(wanted ?? [])].sort(compareVersions);
  return l.filter((v) => all.some((x) => x.version === v)).at(-1) ?? l.at(-1);
}
export interface Resolution {
  community: string;
  mode: "exact" | "latest";
  /** Dependencies first. */
  packages: { name: string; version: string; neededBy: number; deprecated: boolean }[];
  conflicts: string[];
  missing: string[];
  warnings: string[];
}
const historyOf = (community: string, name: string): VersionRecord[] => store().getVersions(`thunderstore:${community}/${name}`) ?? [];
const split = (locator: string): { name: string; version: string | null } => {
  const p = parseDependency(locator);
  if (!p) throw new ProviderError("not_found", `"${locator}" is not Team-Package or Team-Package-1.2.3`);
  return { name: `${p.team}-${p.name}`, version: p.version };
};

/**
 * Walks declared dependencies in the local catalogue. Each package appears once. When the tree asks for two versions of
 * one package the newest is kept and the disagreement is reported. A version that was never published is reported as
 * missing, never swapped for another one.
 */
export function resolveDependencies(game: GameDef, locators: readonly string[], kind?: "exact" | "latest"): Resolution {
  const community = game.ids.thunderstore!;
  const roots = new Map(locators.map(split).map((r) => [r.name, r.version]));
  const mode = kind ?? ([...roots.keys()].some((n) => store().getMod(`thunderstore:${community}/${n}`)?.tags.includes("Modpacks")) ? "exact" : "latest");
  const histories = new Map<string, VersionRecord[]>();
  const history = (n: string): VersionRecord[] => histories.get(n) ?? histories.set(n, historyOf(community, n)).get(n)!;

  let chosen = new Map<string, string>();
  let asked = new Map<string, Map<string, Set<string>>>();
  let order: string[] = [];
  const missing = new Set<string>(), warnings: string[] = [];
  let deps = new Map<string, string[]>();
  // Choosing a newer version of a shared package can change what it needs, so repeat until the choices settle.
  for (let round = 0; round < 8; round++) {
    asked = new Map(); deps = new Map(); missing.clear();
    const next = new Map<string, string>(), queue = [...roots.keys()], seen = new Set<string>();
    while (queue.length) {
      const name = queue.shift()!;
      if (seen.has(name)) continue;
      seen.add(name);
      if (seen.size > 2000) throw new ProviderError("unsupported", "dependency tree is larger than 2000 packages");
      const all = history(name);
      const want = roots.get(name) ?? (mode === "latest" ? all[0]?.version : (chosen.get(name) ?? newestPublished(all, asked.get(name)?.keys()) ?? all[0]?.version));
      const v = all.find((x) => x.version === want);
      if (!v) { missing.add(all.length ? `${name}-${want}: that version is not published (newest is ${all[0]!.version})` : `${name}: not in the ${community} catalogue`); continue; }
      next.set(name, v.version);
      deps.set(name, []);
      for (const d of v.dependencies) {
        if (!d.uid) { missing.add(`${d.name}: unreadable requirement of ${name}`); continue; }
        const child = d.name, need = d.range?.replace(/^>=/, "") ?? null;
        deps.get(name)!.push(child);
        if (need) {
          const by = asked.get(child) ?? asked.set(child, new Map()).get(child)!;
          (by.get(need) ?? by.set(need, new Set()).get(need)!).add(name);
          if (mode === "exact" && !history(child).some((x) => x.version === need) && history(child).length) missing.add(`${child}-${need}: required by ${name} but not published`);
        }
        queue.push(child);
      }
    }
    // Raise any package something else asked a newer version of.
    let settled = next.size === chosen.size && [...next].every(([n, v]) => chosen.get(n) === v);
    if (mode === "exact") for (const [n, by] of asked) {
      const top = [...by.keys()].filter((v) => history(n).some((x) => x.version === v)).sort(compareVersions).at(-1);
      if (top && !roots.get(n) && next.has(n) && compareVersions(top, next.get(n)!) > 0) { next.set(n, top); settled = false; }
    }
    chosen = next;
    if (settled) break;
  }
  order = loadOrder([...chosen.keys()].sort(), (n) => deps.get(n) ?? []);

  const conflicts: string[] = [];
  for (const [name, by] of asked) {
    const got = chosen.get(name);
    if (!got) continue;
    const newer = [...by.keys()].filter((v) => compareVersions(v, got) > 0);
    if (newer.length) conflicts.push(`${name}: ${got} chosen, but ${newer.map((v) => `${[...by.get(v)!][0]} declares ${v}`).join("; ")}`);
    else if (mode === "exact" && by.size > 1) conflicts.push(`${name}: ${[...by.keys()].sort(compareVersions).join(", ")} declared by different packages; ${got} chosen`);
  }
  const packages = order.map((name) => ({ name, version: chosen.get(name)!, neededBy: [...deps.values()].filter((l) => l.includes(name)).length, deprecated: !!store().getMod(`thunderstore:${community}/${name}`)?.deprecated }));
  const melon = order.filter((n) => /-MelonLoader$/i.test(n)), bep = order.filter((n) => /-BepInExPack/i.test(n));
  if (melon.length && bep.length) warnings.push(`the tree needs both MelonLoader (${melon[0]}) and BepInEx (${bep[0]})`);
  else if (game.defaultLoader === "melonloader" && bep.length) warnings.push(`${bep[0]} is a BepInEx pack; ${game.name} mods normally use MelonLoader`);
  else if (game.defaultLoader === "bepinex" && melon.length) warnings.push(`${melon[0]} is MelonLoader; ${game.name} mods normally use BepInEx`);
  if (bep.length > 1) warnings.push(`more than one BepInEx pack: ${bep.join(", ")}`);
  for (const p of packages.filter((x) => x.deprecated).slice(0, 10)) {
    const own = p.name.slice(p.name.lastIndexOf("-") + 1).replace(/_/g, " ");
    const same = store().sameName(own, game.key).filter((m) => m.provider === "thunderstore" && !m.deprecated && !m.uid.endsWith(`/${p.name}`)).slice(0, 2);
    warnings.push(`${p.name} is deprecated${same.length ? `; same name, not a confirmed replacement: ${same.map((m) => m.uid.slice(m.uid.indexOf("/") + 1)).join(", ")}` : ""}`);
  }
  return { community, mode, packages, conflicts, missing: [...missing], warnings };
}

async function ready(game: GameDef, ctx: Ctx): Promise<void> {
  if (syncState(game.ids.thunderstore!)) return;
  let timer: NodeJS.Timeout | undefined;
  // The download carries on if this call gives up, so the next one finds it done.
  const done = await Promise.race([syncCatalogue(game, {}).then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), 20_000); ctx.signal?.addEventListener("abort", () => r(false), { once: true }); })]);
  clearTimeout(timer);
  if (!done) throw new ProviderError("timeout", `the ${game.name} catalogue is still downloading; try again shortly`);
}
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export async function inspectThunderstore(operation: string, args: ReadArgs, ctx: Ctx): Promise<unknown> {
  onlyArgs(args, "game", "locator", ...(operation === "dependencies" ? ["kind", "limit", "offset"] : operation === "manifest" ? ["kind", "query", "limit", "offset"] : operation === "versions" ? ["limit", "offset"] : []));
  const locators = (args.locator ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const prefix = /^(?:thunderstore:)?(?:([^/]+)\/)?(.+)$/;
  const inLocator = locators.map((l) => prefix.exec(l)?.[1]).find(Boolean);
  const game = findGame(args.game ?? inLocator ?? "");
  if (!game?.ids.thunderstore) throw new ProviderError("unsupported", "name a Thunderstore game, or start the locator with its community, as in bonelab/Team-Package");
  const community = game.ids.thunderstore;
  if (locators.some((l) => (prefix.exec(l)![1] ?? community) !== community)) throw new ProviderError("unsupported", "all packages must be from one game");
  const names = locators.map((l) => prefix.exec(l)![2]!);
  await ready(game, ctx);
  const offset = Number(args.offset ?? 0), limit = Number(args.limit ?? 50);
  const page = <T>(all: T[]): { total: number; items: T[]; next: number | null } => ({ total: all.length, items: all.slice(offset, offset + limit), next: offset + limit < all.length ? offset + limit : null });

  if (operation === "changes") {
    const st = syncState(community)!, gone = Object.entries(removedPackages(community));
    const l = st.last;
    return { community, synced: new Date(st.at).toISOString(), packages: st.total, last_update: l ? { at: new Date(l.at).toISOString(), ...l.counts, parts: l.chunks, bytes: l.bytes, added: l.added.slice(0, 20), deprecated: l.deprecated.slice(0, 20) } : null, removed: gone.slice(0, 30).map(([n, t]) => `${n} (last listed ${day(t.seen)})`), removed_total: gone.length };
  }
  if (!names.length) throw new ProviderError("unsupported", "pass locator");
  if (operation === "versions") {
    if (names.length > 1) throw new ProviderError("unsupported", "pass one package");
    const { name } = split(names[0]!), all = historyOf(community, name);
    if (!all.length) throw new ProviderError("not_found", removedPackages(community)[name] ? `${name} was removed from the catalogue` : `${name} is not in the ${community} catalogue`);
    return { community, package: name, ...page(all.map((v) => `${v.version} ${v.publishedAt?.slice(0, 10) ?? "?"} ${v.downloads ?? "?"} downloads ${v.dependencies.length} deps`)) };
  }
  const kind = args.kind;
  if (kind !== undefined && kind !== "exact" && kind !== "latest") throw new ProviderError("unsupported", 'kind is "exact" or "latest"');
  const r = resolveDependencies(game, names, operation === "manifest" ? (kind ?? "latest") : kind);
  if (operation === "manifest") {
    if (r.missing.length) throw new ProviderError("unsupported", `cannot write a manifest with unresolved requirements: ${r.missing.slice(0, 5).join("; ")}`);
    const name = (args.query ?? "Modpack").replace(/[^A-Za-z0-9_]+/g, "_").slice(0, 128) || "Modpack";
    const { items, ...rest } = page(r.packages.map((p) => `${p.name}-${p.version}`));
    return { name, version_number: "1.0.0", website_url: "", description: `${r.packages.length} packages for ${game.name}`, dependencies: items, ...rest, warnings: [...r.warnings, ...r.conflicts] };
  }
  const { items, ...rest } = page(r.packages.map((p) => `${p.name} ${p.version}${p.neededBy > 1 ? ` (shared by ${p.neededBy})` : ""}${p.deprecated ? " DEPRECATED" : ""}`));
  return { community, mode: r.mode, load_order: items, ...rest, conflicts: r.conflicts, missing: r.missing, warnings: r.warnings };
}
