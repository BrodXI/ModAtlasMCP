import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { parse as parseYaml } from "yaml";
import { findGame } from "../games.ts";
import { openZipFile } from "../analysis/zip.ts";
import { inspectZip, type Artifact } from "../analysis/inspect.ts";
import { readAssembly } from "../analysis/dotnet.ts";
import { mapPool } from "../util/pool.ts";
import { loadConfig } from "../config.ts";

/** Everything here only reads. Nothing in this module opens a file for writing. */
export interface Installed { name: string; version: string | null; id: string | null; enabled: boolean; path: string; uid: string | null; artifact: Artifact | null; source: string }
export interface Setup { kind: string; name: string; path: string; game: string | null; gameVersion: string | null; loader: string | null; mods: number | null }

const dirs = (p: string): string[] => { try { return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };
const files = (p: string): string[] => { try { return readdirSync(p, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name); } catch { return []; } };
const text = (p: string): string | null => { try { return statSync(p).size < 20e6 ? readFileSync(p, "utf8") : null; } catch { return null; } };
const ini = (s: string, k: string): string | null => new RegExp(`^\\s*${k}\\s*=\\s*(.*?)\\s*$`, "im").exec(s)?.[1] ?? null;

function roots(): { appdata: string; local: string; steam: string[] } {
  const h = homedir();
  const appdata = process.env.APPDATA ?? (process.platform === "darwin" ? join(h, "Library", "Application Support") : (process.env.XDG_CONFIG_HOME ?? join(h, ".config")));
  const local = process.env.LOCALAPPDATA ?? (process.platform === "darwin" ? join(h, "Library", "Application Support") : join(h, ".local", "share"));
  const guess = [join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam"), join(h, ".steam", "steam"), join(h, ".local", "share", "Steam"), join(h, "Library", "Application Support", "Steam")];
  const steam = new Set<string>();
  for (const g of guess) {
    const v = text(join(g, "steamapps", "libraryfolders.vdf"));
    if (!v) continue;
    steam.add(g);
    for (const m of v.matchAll(/"path"\s+"([^"]+)"/g)) steam.add(m[1]!.replace(/\\\\/g, "\\"));
  }
  return { appdata, local, steam: [...steam] };
}
/** Finds mod-manager profiles and game folders in their usual places. */
export function discover(): Setup[] {
  const { appdata, local, steam } = roots();
  const out: Setup[] = [];
  const add = (s: Partial<Setup> & Pick<Setup, "kind" | "name" | "path">): void => { out.push({ game: null, gameVersion: null, loader: null, mods: null, ...s }); };
  for (const [kind, base] of [["r2modman", join(appdata, "r2modmanPlus-local")], ["thunderstore-mod-manager", join(appdata, "Thunderstore Mod Manager", "DataFolder")]] as const)
    for (const g of dirs(base)) for (const p of dirs(join(base, g, "profiles"))) {
      const y = text(join(base, g, "profiles", p, "mods.yml"));
      if (y !== null) add({ kind, name: p, path: join(base, g, "profiles", p), game: findGame(g.replace(/([a-z])([A-Z])/g, "$1 $2"))?.key ?? findGame(g)?.key ?? g, mods: (y.match(/^- /gm) ?? []).length });
    }
  for (const base of [join(appdata, "PrismLauncher", "instances"), join(local, "PrismLauncher", "instances"), join(appdata, "MultiMC", "instances")])
    for (const i of dirs(base)) if (existsSync(join(base, i, "instance.cfg"))) add(prism(join(base, i)));
  const mc = process.platform === "win32" ? join(appdata, ".minecraft") : join(homedir(), ".minecraft");
  if (existsSync(join(mc, "mods"))) add({ kind: "minecraft", name: ".minecraft", path: mc, game: "minecraft", mods: files(join(mc, "mods")).filter((f) => /\.jar(\.disabled)?$/.test(f)).length });
  for (const i of dirs(join(local, "ModOrganizer"))) if (existsSync(join(local, "ModOrganizer", i, "ModOrganizer.ini"))) add({ kind: "mod-organizer-2", name: i, path: join(local, "ModOrganizer", i), game: findGame(ini(text(join(local, "ModOrganizer", i, "ModOrganizer.ini")) ?? "", "gameName") ?? "")?.key ?? null });
  for (const g of dirs(join(appdata, "Vortex"))) if (existsSync(join(appdata, "Vortex", g, "mods"))) add({ kind: "vortex", name: g, path: join(appdata, "Vortex", g, "mods"), game: findGame({ skyrimse: "skyrim se", fallout4: "fallout 4" }[g] ?? g)?.key ?? g, mods: dirs(join(appdata, "Vortex", g, "mods")).length });
  for (const s of steam) for (const app of dirs(join(s, "steamapps", "workshop", "content"))) {
    const key = findGameBySteam(app);
    add({ kind: "steam-workshop", name: `workshop ${app}`, path: join(s, "steamapps", "workshop", "content", app), game: key, mods: dirs(join(s, "steamapps", "workshop", "content", app)).length });
  }
  const pz = join(homedir(), "Zomboid", "mods");
  if (existsSync(pz)) add({ kind: "zomboid", name: "Zomboid local mods", path: pz, game: "project-zomboid", mods: dirs(pz).length });
  for (const d of loadConfig().scanDirs) if (existsSync(d)) add({ kind: "custom", name: basename(d), path: d });
  return out;
}
const findGameBySteam = (app: string): string | null => ({ "108600": "project-zomboid", "4000": "garrys-mod", "294100": "rimworld" })[app] ?? null;
function prism(path: string): Setup {
  const cfg = text(join(path, "instance.cfg")) ?? "";
  let gameVersion: string | null = null, loader: string | null = null;
  try {
    const pack = JSON.parse(text(join(path, "mmc-pack.json")) ?? "{}") as { components?: { uid: string; version: string }[] };
    for (const c of pack.components ?? []) {
      if (c.uid === "net.minecraft") gameVersion = c.version;
      loader ??= ({ "net.fabricmc.fabric-loader": "fabric", "org.quiltmc.quilt-loader": "quilt", "net.minecraftforge": "forge", "net.neoforged": "neoforge" } as Record<string, string>)[c.uid] ?? null;
    }
  } catch { /* leave unknown */ }
  const mods = [".minecraft", "minecraft"].map((d) => join(path, d, "mods")).find(existsSync);
  return { kind: "prism", name: ini(cfg, "name") ?? basename(path), path, game: "minecraft", gameVersion, loader, mods: mods ? files(mods).filter((f) => /\.jar(\.disabled)?$/.test(f)).length : 0 };
}
export function sha(path: string, algo = "sha1"): Promise<string> {
  return new Promise((res, rej) => { const h = createHash(algo); createReadStream(path).on("data", (d) => h.update(d)).on("error", rej).on("end", () => res(h.digest("hex"))); });
}
function walk(p: string, re: RegExp, depth = 5, out: string[] = []): string[] {
  if (depth < 0 || out.length > 5000) return out;
  for (const f of files(p)) if (re.test(f)) out.push(join(p, f));
  for (const d of dirs(p)) if (d !== "node_modules" && d !== ".git") walk(join(p, d), re, depth - 1, out);
  return out;
}

/** Works out what kind of mod folder a path is and lists what is installed there. */
export async function scan(pathIn: string, o: { inspect?: boolean } = {}): Promise<{ setup: Setup; mods: Installed[]; problems: string[] }> {
  let path = resolve(pathIn);
  if (!existsSync(path)) throw new Error(`${path} does not exist`);
  const problems: string[] = [];
  const setup: Setup = { kind: "folder", name: basename(path), path, game: null, gameVersion: null, loader: null, mods: null };
  const mods: Installed[] = [];
  const done = (): { setup: Setup; mods: Installed[]; problems: string[] } => { setup.mods = mods.length; return { setup, mods, problems }; };

  if (existsSync(join(path, "mods.yml"))) {
    setup.kind = "r2modman";
    const g = basename(resolve(path, "..", ".."));
    const def = findGame(g.replace(/([a-z])([A-Z])/g, "$1 $2")) ?? findGame(g);
    setup.game = def?.key ?? null;
    setup.loader = def?.defaultLoader ?? null;
    const list = (parseYaml(readFileSync(join(path, "mods.yml"), "utf8")) ?? []) as { name: string; displayName?: string; versionNumber: { major: number; minor: number; patch: number }; enabled: boolean }[];
    for (const m of list) {
      const version = `${m.versionNumber.major}.${m.versionNumber.minor}.${m.versionNumber.patch}`;
      const dir = join(path, "BepInEx", "plugins", m.name);
      let artifact: Artifact | null = null;
      if (o.inspect && existsSync(dir)) artifact = dllArtifact(walk(dir, /\.dll(\.old)?$/i));
      if (m.enabled && !existsSync(dir) && !existsSync(join(path, "BepInEx", "patchers", m.name)) && !/BepInEx|MelonLoader/i.test(m.name)) problems.push(`${m.name} is listed as enabled but has no plugin folder`);
      mods.push({ name: m.displayName ?? m.name, version, id: m.name, enabled: m.enabled, path: dir, uid: def?.ids.thunderstore ? `thunderstore:${def.ids.thunderstore}/${m.name}` : null, artifact, source: "mods.yml" });
    }
    return done();
  }
  if (existsSync(join(path, "ModOrganizer.ini")) || (existsSync(join(path, "mods")) && existsSync(join(path, "profiles")))) {
    setup.kind = "mod-organizer-2";
    const mo = text(join(path, "ModOrganizer.ini")) ?? "";
    const game = findGame(ini(mo, "gameName") ?? "");
    setup.game = game?.key ?? null;
    const prof = (ini(mo, "selected_profile") ?? "Default").replace(/^@ByteArray\((.*)\)$/, "$1");
    setup.name = `${setup.name} (${prof})`;
    const order = (text(join(path, "profiles", prof, "modlist.txt")) ?? "").split(/\r?\n/).filter((l) => /^[+-]/.test(l) && !l.endsWith("_separator"));
    for (const l of order.reverse()) {
      const n = l.slice(1), meta = text(join(path, "mods", n, "meta.ini")) ?? "", id = ini(meta, "modid");
      if (l[0] === "+" && !existsSync(join(path, "mods", n))) problems.push(`${n} is enabled in the profile but its folder is missing`);
      mods.push({ name: n, version: ini(meta, "version"), id, enabled: l[0] === "+", path: join(path, "mods", n), uid: id && Number(id) > 0 && game?.ids.nexus ? `nexus:${game.ids.nexus}/${id}` : null, artifact: null, source: "MO2 profile" });
    }
    return done();
  }
  if (existsSync(join(path, "instance.cfg"))) {
    Object.assign(setup, prism(path));
    path = [".minecraft", "minecraft"].map((d) => join(path, d)).find(existsSync) ?? path;
  }
  const jarDir = [path, join(path, "mods")].find((d) => files(d).some((f) => /\.jar(\.disabled)?$/.test(f)));
  if (jarDir) {
    if (setup.kind === "folder") setup.kind = "minecraft";
    setup.game = "minecraft";
    const jars = files(jarDir).filter((f) => /\.jar(\.disabled)?$/.test(f));
    for (const f of files(jarDir)) if (!/\.jar(\.disabled)?$/.test(f) && !/^\./.test(f)) problems.push(`${f} is not a mod jar`);
    const tally = new Map<string, number>();
    mods.push(...await mapPool(jars, 6, async (f): Promise<Installed> => {
      const p = join(jarDir, f);
      let artifact: Artifact | null = null;
      try { const z = await openZipFile(p); try { artifact = await inspectZip(z, { patches: !!o.inspect }); } finally { await z.close(); } } catch (e) { problems.push(`${f} cannot be read: ${(e as Error).message}`); }
      for (const l of artifact?.loaders ?? []) tally.set(l, (tally.get(l) ?? 0) + 1);
      const id = artifact?.ids[0];
      return { name: id?.name ?? id?.id ?? f, version: id?.version ?? null, id: id?.id ?? null, enabled: !f.endsWith(".disabled"), path: p, uid: null, artifact, source: "jar metadata" };
    }));
    setup.loader ??= [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return done();
  }
  const bep = existsSync(join(path, "BepInEx")) ? join(path, "BepInEx", "plugins") : basename(path) === "plugins" ? path : null;
  const melon = existsSync(join(path, "MelonLoader")) || existsSync(join(path, "UserLibs")) ? join(path, "Mods") : null;
  if (bep || melon) {
    setup.kind = bep ? "bepinex" : "melonloader";
    setup.loader = setup.kind;
    for (const f of walk((bep ?? melon)!, /\.dll$/i)) {
      const a = dllArtifact([f]);
      if (!a.ids.length) continue;
      mods.push({ name: a.ids[0]!.name ?? a.ids[0]!.id, version: a.ids[0]!.version, id: a.ids[0]!.id, enabled: true, path: f, uid: null, artifact: a, source: "assembly metadata" });
    }
    return done();
  }
  if (existsSync(join(path, "vortex.deployment.json")) || files(path).some((f) => /^vortex\.deployment.*\.json$/.test(f)) || files(join(path, "Data")).some((f) => /^vortex\.deployment.*\.json$/.test(f))) {
    setup.kind = "vortex-deployment";
    const d = files(path).some((f) => /^vortex\.deployment/.test(f)) ? path : join(path, "Data");
    const f = files(d).find((x) => /^vortex\.deployment.*\.json$/.test(x))!;
    const j = JSON.parse(readFileSync(join(d, f), "utf8")) as { gameId?: string; files: { source: string }[] };
    // Vortex names games its own way; only the ids it shares with a known game are mapped to Nexus pages.
    const vortex = j.gameId ? findGame({ skyrimse: "skyrim se", fallout4: "fallout 4", bladeandsorcery: "blade & sorcery" }[j.gameId] ?? j.gameId) : null;
    if (vortex) setup.game ??= vortex.key;
    for (const s of new Set(j.files.map((x) => x.source))) { const id = /-(\d+)-[\d-]+-\d{9,}$/.exec(s)?.[1] ?? null; mods.push({ name: s, version: null, id, enabled: true, path: d, uid: id && vortex?.ids.nexus ? `nexus:${vortex.ids.nexus}/${id}` : null, artifact: null, source: "Vortex deployment manifest" }); }
    return done();
  }
  // Project Zomboid: mod.info files, either loose or inside Workshop item folders (Build 42 nests them by version).
  const infos = walk(path, /^mod\.info$/i, 6);
  if (infos.length) {
    setup.kind = "zomboid";
    setup.game = "project-zomboid";
    const seen = new Map<string, Installed>();
    for (const f of infos) {
      const s = text(f) ?? "", id = ini(s, "id");
      if (!id) { problems.push(`${f} has no id=`); continue; }
      const ws = /[\\/](\d{6,})[\\/]mods[\\/]/.exec(f)?.[1] ?? null;
      const key = `${ws}|${id}`;
      if (seen.has(key)) continue;
      const req = (ini(s, "require") ?? "").split(/[,;]/).map((x) => x.trim().replace(/^\\/, "")).filter(Boolean);
      const artifact: Artifact = { kind: "other", loaders: [], ids: [{ id, version: ini(s, "modversion") }], provides: [], deps: [...req.map((r) => ({ id: r, ranges: ["*"], relation: "required" as const })), ...(ini(s, "incompatible") ?? "").split(/[,;]/).map((x) => x.trim().replace(/^\\/, "")).filter(Boolean).map((r) => ({ id: r, ranges: ["*"], relation: "breaks" as const }))], side: null, patches: [], assemblies: [], overrides: luaOverrides(resolve(f, "..")), networked: null, notes: [] };
      const m: Installed = { name: ini(s, "name") ?? id, version: ini(s, "modversion"), id, enabled: true, path: resolve(f, ".."), uid: ws ? `steam:${ws}` : null, artifact, source: "mod.info" };
      seen.set(key, m);
      mods.push(m);
    }
    return done();
  }
  problems.push("no recognised mod layout: expected a mods folder with jars, BepInEx, MelonLoader, mods.yml, an MO2 instance, a Vortex deployment or mod.info files");
  return done();
}
/** Lua and script files shipped under a mod's media folder. Two mods shipping the same path means one replaces the other. */
function luaOverrides(dir: string): string[] {
  const base = [join(dir, "media"), join(dir, "42", "media"), join(dir, "common", "media")].find(existsSync);
  return base ? walk(base, /\.(lua|txt)$/i, 6).map((f) => "media" + f.slice(base.length).replace(/\\/g, "/")).filter((f) => !/\/(Translate|shared\/Translate)\//i.test(f) && !/sandbox-options\.txt$/.test(f)).slice(0, 500) : [];
}
function dllArtifact(paths: string[]): Artifact {
  const a: Artifact = { kind: "bepinex", loaders: ["bepinex"], ids: [], provides: [], deps: [], side: null, patches: [], assemblies: [], overrides: [], networked: false, notes: [] };
  for (const p of paths) {
    let b: Buffer;
    try { if (statSync(p).size > 40e6) continue; b = readFileSync(p); } catch { continue; }
    const i = readAssembly(b);
    if (!i) continue;
    a.assemblies.push({ name: i.name, version: i.version, sha: createHash("sha256").update(b).digest("hex").slice(0, 16) });
    a.ids.push(...i.plugins.map((x) => ({ id: x.guid, version: x.version, name: x.name })));
    if (i.melon) { a.kind = "melonloader"; a.loaders = ["melonloader"]; a.ids.push({ id: i.melon.name, version: i.melon.version, name: i.melon.name }); }
    a.deps.push(...i.dependencies.map((d) => ({ id: d.guid, ranges: [d.version && /^[\d.]+$/.test(d.version) ? `>=${d.version}` : "*"], relation: d.soft ? ("optional" as const) : ("required" as const) })), ...i.incompatibilities.map((x) => ({ id: x, ranges: ["*"], relation: "breaks" as const })));
    a.patches.push(...i.harmony.filter((h) => h.method).map((h) => ({ target: h.type, method: h.method!, how: "Harmony" })));
    a.networked ||= i.usesNetcode && i.plugins.length > 0;
  }
  return a;
}
