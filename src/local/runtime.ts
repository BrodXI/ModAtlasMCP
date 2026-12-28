import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { unzipSync } from "fflate";
import type { Pack, PackEntry } from "../pack/model.ts";
import { allowedDownload } from "../analysis/zip.ts";
import { latestLoader } from "../pack/build.ts";
import { rawFetch, readCapped, getJson } from "../util/http.ts";
import { mapPool } from "../util/pool.ts";
import { subDir } from "../util/paths.ts";
import { diagnose, type CrashReport } from "./crash.ts";

/**
 * Runs mods for real, so every function here is reachable only after the user has explicitly authorised it.
 * A run happens in a fresh directory under the Mod Atlas data folder; existing games, saves and profiles are not touched.
 */
export type Outcome = "started" | "loaded-until-eula" | "crashed" | "exited" | "timeout" | "cannot-run";
export interface RunResult { outcome: Outcome; seconds: number; detail: string; report: CrashReport | null; profile: string; logTail: string }
type Say = (note: string, done?: number, total?: number) => void;

const inside = (root: string, p: string): string => {
  const t = resolve(root, p), r = relative(root, t);
  if (isAbsolute(p) || r === "" || r.startsWith("..") || isAbsolute(r)) throw new Error(`refusing to write outside the profile: ${p}`);
  return t;
};
async function download(e: PackEntry, signal?: AbortSignal): Promise<Buffer> {
  const f = e.version.file;
  if (!f?.url || !allowedDownload(f.url)) throw new Error(`${e.name} has no direct download; get it from ${e.url}`);
  const key = createHash("sha256").update(f.url).digest("hex").slice(0, 32);
  const cached = join(subDir("downloads"), key);
  const good = (b: Buffer): boolean => {
    const h = f.hashes.sha512 ? ["sha512", f.hashes.sha512] : f.hashes.sha1 ? ["sha1", f.hashes.sha1] : f.hashes.md5 ? ["md5", f.hashes.md5] : null;
    return h ? createHash(h[0]!).update(b).digest("hex") === h[1] : !f.size || b.length === f.size;
  };
  if (existsSync(cached)) { const b = readFileSync(cached); if (good(b)) return b; }
  const r = await rawFetch(f.url, { timeout: 180_000, ...(signal ? { signal } : {}) });
  if (r.url && !allowedDownload(r.url)) throw new Error(`${e.name}: download redirected to an unknown host`);
  const b = Buffer.from(await readCapped(r, 600e6));
  if (!good(b)) throw new Error(`${e.name}: downloaded file does not match its published ${Object.keys(f.hashes)[0] ?? "size"}`);
  writeFileSync(cached, b);
  return b;
}
/** Lays a Thunderstore package out the way r2modman does: known folders map across, everything else goes under plugins/<package>. */
export function layoutBepInEx(pkg: string, names: string[], loader: string): [string, string][] {
  const isLoader = /-(BepInExPack.*|MelonLoader)$/i.test(pkg);
  const out: [string, string][] = [];
  for (const n of names) {
    if (n.endsWith("/")) continue;
    const p = n.replace(/\\/g, "/");
    if (isLoader) { const m = /^(?:BepInExPack[^/]*|MelonLoader(?=\/MelonLoader\/))\/(.+)$/i.exec(p); if (m) out.push([n, m[1]!]); else if (/^(MelonLoader\/|version\.dll|dobby\.dll)/i.test(p)) out.push([n, p]); continue; }
    if (/^(icon\.png|manifest\.json|README\.md|CHANGELOG\.md|LICENSE.*)$/i.test(p)) continue;
    if (loader === "melonloader") { const m = /^(?:.*\/)?(Mods|Plugins|UserLibs|UserData)\/(.+)$/i.exec(p); out.push([n, m ? `${m[1]}/${m[2]}` : `Mods/${basename(p)}`]); continue; }
    const m = /^(?:BepInEx\/)?(plugins|patchers|core|monomod|config)\/(.+)$/i.exec(p);
    const dir = m?.[1]!.toLowerCase();
    out.push([n, m ? (dir === "config" ? `BepInEx/config/${m[2]}` : `BepInEx/${dir}/${pkg}/${m[2]}`) : `BepInEx/plugins/${pkg}/${p.replace(/^BepInEx\//i, "")}`]);
  }
  return out;
}
/** Downloads a pack (verifying hashes) into `dir`. */
export async function materialise(p: Pack, dir: string, o: { only?: Set<string>; signal?: AbortSignal; say?: Say }): Promise<{ written: string[]; missing: string[] }> {
  const written: string[] = [], missing: string[] = [];
  let done = 0;
  const list = p.entries.filter((e) => !o.only || o.only.has(e.uid));
  await mapPool(list, 6, async (e) => {
    let b: Buffer;
    try { b = await download(e, o.signal); } catch (err) { missing.push((err as Error).message); return; }
    const put = (rel: string, d: Uint8Array): void => { const t = inside(dir, rel); mkdirSync(dirname(t), { recursive: true }); writeFileSync(t, d); written.push(rel); };
    if (p.game === "minecraft") put(`mods/${basename(e.version.file!.filename.replace(/\\/g, "/"))}`, b);
    else {
      let total = 0;
      const z = unzipSync(b, { filter: (f) => { total += f.originalSize; if (total > 3e9) throw new Error(`${e.name} unpacks to more than 3 GB`); return true; } });
      for (const [from, to] of layoutBepInEx(e.uid.slice(e.uid.indexOf("/") + 1), Object.keys(z), p.loader ?? "bepinex")) put(to, z[from]!);
    }
    o.say?.("downloading", ++done, list.length);
  }, o.signal);
  return { written, missing };
}

interface Launch { cmd: string; args: string[]; cwd: string; logs: string[]; success: RegExp; stop?: string }
const kill = (c: ChildProcess): void => {
  if (c.exitCode !== null || !c.pid) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(c.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  else { try { process.kill(-c.pid, "SIGKILL"); } catch { c.kill("SIGKILL"); } }
};
/** Mods are strangers' code, so they do not get to read keys out of the environment. */
const safeEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/key|token|secret|passw|credential|auth|^MODATLAS_|^(ANTHROPIC|CLAUDE|AWS|GITHUB|GH)_/i.test(k)));
/** Starts a process, watches its output and log files, and classifies what happened. */
export async function runAndWatch(l: Launch, seconds: number, installed: { name: string; id: string | null }[], signal?: AbortSignal): Promise<Omit<RunResult, "profile">> {
  const t0 = Date.now();
  let out = "";
  const child = spawn(l.cmd, l.args, { cwd: l.cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"], env: safeEnv() });
  child.stdin.on("error", () => undefined);
  const grab = (d: Buffer): void => { out += d.toString(); if (out.length > 6e6) out = out.slice(-4e6); };
  child.stdout.on("data", grab);
  child.stderr.on("data", grab);
  const all = (): string => out + l.logs.map((f) => { try { return statSync(f).size < 20e6 ? "\n" + readFileSync(f, "utf8") : ""; } catch { return ""; } }).join("");
  let spawnErr: Error | null = null;
  const exit = new Promise<number | null>((r) => { child.on("exit", (c) => r(c)); child.on("error", (e) => { spawnErr = e; r(null); }); });
  let outcome: Outcome = "timeout", detail = `no success or failure within ${seconds}s`;
  let ended = false;
  void exit.then(() => { ended = true; });
  while (Date.now() - t0 < seconds * 1000) {
    if (signal?.aborted) { kill(child); signal.throwIfAborted(); }
    const s = all();
    if (l.success.test(s)) {
      // Crashes often follow a successful start by a moment, so give it a short grace period.
      await new Promise((r) => setTimeout(r, 3000));
      if (!ended || child.exitCode === 0) { outcome = "started"; detail = "reached the ready state"; } else { outcome = "crashed"; detail = "reached the ready state, then died"; }
      break;
    }
    if (ended) {
      if (spawnErr) { outcome = "cannot-run"; detail = (spawnErr as Error).message; }
      else if (/You need to agree to the EULA/i.test(s)) { outcome = "loaded-until-eula"; detail = "every mod was accepted by the loader and the server stopped at the unaccepted EULA"; }
      else { const c = child.exitCode; outcome = c === 0 ? "exited" : "crashed"; detail = `process ended with code ${c}`; }
      break;
    }
    await Promise.race([exit, new Promise((r) => setTimeout(r, 400))]);
  }
  if (!ended) {
    if (l.stop) { child.stdin.write(l.stop + "\n"); await Promise.race([exit, new Promise((r) => setTimeout(r, 15_000))]); }
    if (!ended) kill(child);
  }
  const s = all();
  const report = outcome === "started" || outcome === "cannot-run" || outcome === "loaded-until-eula" ? null : diagnose(s, installed);
  // Some launchers exit with code 0 after a fatal error, so the log decides.
  if (outcome === "exited" && report?.exception) { outcome = "crashed"; detail = "the process ended before it was ready, after an error"; }
  return { outcome, detail, seconds: Math.round((Date.now() - t0) / 100) / 10, report, logTail: s.slice(-3000) };
}

export interface TestOptions { gamePath?: string | null; acceptEula?: boolean; seconds?: number; java?: string; only?: Set<string>; signal?: AbortSignal; say?: Say }
/** One isolated launch of a pack (or a subset of it). */
export async function testPack(p: Pack, o: TestOptions): Promise<RunResult> {
  const dir = join(subDir("profiles"), `${p.id}-${randomBytes(3).toString("hex")}`);
  mkdirSync(dir, { recursive: true });
  const { missing } = await materialise(p, dir, o);
  const names = p.entries.map((e) => ({ name: e.name, id: e.uid.split(/[:/]/).pop()! }));
  const cannot = (detail: string): RunResult => ({ outcome: "cannot-run", seconds: 0, detail, report: null, profile: dir, logTail: "" });
  if (missing.length) return cannot(`could not download ${missing.length} file(s): ${missing.slice(0, 5).join("; ")}`);
  let l: Launch;
  if (p.game === "minecraft") {
    if (p.loader !== "fabric") return cannot(`automatic server tests exist for Fabric only; this pack uses ${p.loader}`);
    const lv = p.loaderVersion ?? (await latestLoader("fabric", p.gameVersion));
    const inst = (await getJson<{ version: string; stable: boolean }[]>("https://meta.fabricmc.net/v2/versions/installer", { ttl: 864e5 })).find((x) => x.stable)!.version;
    const jar = join(subDir("downloads"), `fabric-server-${p.gameVersion}-${lv}-${inst}.jar`);
    if (!existsSync(jar)) writeFileSync(jar, await readCapped(await rawFetch(`https://meta.fabricmc.net/v2/versions/loader/${p.gameVersion}/${lv}/${inst}/server/jar`, { timeout: 60_000 }), 20e6));
    copyFileSync(jar, join(dir, "fabric-server.jar"));
    // The launcher downloads Minecraft itself from Mojang; keep that between runs.
    const shared = join(subDir("downloads"), `server-cache-${p.gameVersion}-${lv}`);
    for (const d of [".fabric", "libraries", "versions"]) if (existsSync(join(shared, d))) cpSync(join(shared, d), join(dir, d), { recursive: true });
    writeFileSync(join(dir, "server.properties"), `server-port=${20000 + Math.floor(Math.random() * 20000)}\nserver-ip=127.0.0.1\nonline-mode=false\nlevel-name=world\nview-distance=4\n`);
    if (o.acceptEula) writeFileSync(join(dir, "eula.txt"), "eula=true\n");
    l = { cmd: o.java ?? "java", args: ["-Xmx4G", "-jar", "fabric-server.jar", "nogui"], cwd: dir, logs: [join(dir, "logs", "latest.log")], success: /Done \([\d.,]+s\)!/, stop: "stop" };
    o.say?.("starting the Fabric server");
    const r = await runAndWatch(l, o.seconds ?? 300, names, o.signal);
    for (const d of [".fabric", "libraries", "versions"]) if (existsSync(join(dir, d)) && !existsSync(join(shared, d))) cpSync(join(dir, d), join(shared, d), { recursive: true });
    return { ...r, profile: dir };
  }
  if (!o.gamePath || !existsSync(o.gamePath) || !statSync(o.gamePath).isFile()) return cannot("this game needs game_path: the full path of the game's own executable");
  if (p.loader === "bepinex") {
    const pre = join(dir, "BepInEx", "core", "BepInEx.Preloader.dll");
    if (!existsSync(pre)) return cannot("the pack has no BepInEx loader package");
    // Doorstop reads its target from the command line, so the game folder needs only the proxy DLL it may already have.
    const proxy = join(dirname(o.gamePath), "winhttp.dll");
    if (!existsSync(proxy)) return cannot("winhttp.dll (the BepInEx loader proxy) is not next to the game executable. Start the game once modded from r2modman, which places it, then try again. Mod Atlas does not write into the game folder.");
    const v4 = /target_assembly/.test((() => { try { return readFileSync(join(dir, "doorstop_config.ini"), "utf8"); } catch { return ""; } })());
    l = { cmd: o.gamePath, args: v4 ? ["--doorstop-enabled", "true", "--doorstop-target-assembly", pre] : ["--doorstop-enable", "true", "--doorstop-target", pre], cwd: dirname(o.gamePath), logs: [join(dir, "BepInEx", "LogOutput.log")], success: /Chainloader startup complete/ };
  } else if (p.loader === "melonloader") {
    l = { cmd: o.gamePath, args: ["--melonloader.basedir", dir], cwd: dirname(o.gamePath), logs: [join(dir, "MelonLoader", "Latest.log")], success: /\bMods? loaded\.?\s*$|Support Module Loaded/im };
  } else return cannot(`no launch adapter for ${p.loader ?? "this game"}`);
  o.say?.("starting the game");
  return { ...(await runAndWatch(l, o.seconds ?? 180, names, o.signal)), profile: dir };
}

/**
 * Finds the smallest set of mods that still fails (delta debugging), always testing with dependencies included.
 * Unlike halving, this also finds crashes that need two mods together.
 */
export async function bisect(picks: readonly string[], closure: (s: readonly string[]) => Set<string>, fails: (enabled: Set<string>) => Promise<string | false>, maxRuns = 40, say?: Say): Promise<{ culprits: string[]; runs: number; conclusive: boolean }> {
  let runs = 0, original: string | null = null;
  const memo = new Map<string, boolean>();
  const bad = async (s: readonly string[]): Promise<boolean> => {
    const set = closure(s), k = [...set].sort().join("|");
    if (memo.has(k)) return memo.get(k)!;
    if (runs >= maxRuns) return false;
    runs++;
    say?.(`bisect run ${runs}: ${set.size} mods enabled`);
    const got = await fails(set);
    // Leaving mods out can cause new failures of its own. Only the failure we started with counts.
    if (got !== false) original ??= got;
    const r = got !== false && got === original;
    memo.set(k, r);
    return r;
  };
  if (!(await bad(picks))) return { culprits: [], runs, conclusive: true };
  if (await bad([])) return { culprits: [], runs, conclusive: true };
  let cur = [...picks], n = 2;
  while (cur.length >= 2 && runs < maxRuns) {
    const size = Math.ceil(cur.length / n);
    const parts = Array.from({ length: Math.ceil(cur.length / size) }, (_, i) => cur.slice(i * size, (i + 1) * size));
    let hit = false;
    for (const part of parts) if (await bad(part)) { cur = part; n = 2; hit = true; break; }
    if (!hit && parts.length > 2) for (const part of parts) { const rest = cur.filter((x) => !part.includes(x)); if (await bad(rest)) { cur = rest; n = Math.max(n - 1, 2); hit = true; break; } }
    if (!hit) { if (n >= cur.length) break; n = Math.min(cur.length, n * 2); }
  }
  return { culprits: cur, runs, conclusive: runs < maxRuns };
}
/** What makes two failed launches "the same failure". */
export const failure = (r: RunResult): string | false => (r.outcome === "crashed" || r.outcome === "exited" || r.outcome === "timeout" ? [r.outcome === "timeout" ? "timeout" : "crash", r.report?.kind, r.report?.suspects[0]?.mod, /[\w$]+(?:Exception|Error)\b/.exec(r.report?.exception ?? "")?.[0]].join("|") : false);
/** Dependencies of a selection within a pack. */
export const packClosure = (p: Pack) => (s: readonly string[]): Set<string> => {
  const by = new Map(p.entries.map((e) => [e.uid, e]));
  const out = new Set(p.entries.filter((e) => e.role === "base").map((e) => e.uid));
  const go = (u: string): void => { if (out.has(u)) return; out.add(u); by.get(u)?.dependsOn.forEach(go); };
  s.forEach(go);
  return out;
};

// ---- installing into an existing folder, always reversible -----------------------------------------------------------
interface Receipt { id: string; pack: string; target: string; at: string; added: string[]; replaced: string[] }
/** Copies a pack into `target`, moving anything it would replace into a backup first. */
export async function installPack(p: Pack, target: string, o: { signal?: AbortSignal; say?: Say }): Promise<Receipt> {
  const root = resolve(target);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${root} is not an existing folder`);
  const id = `install_${Date.now().toString(36)}`;
  const stage = join(subDir("backups"), id, "stage"), saved = join(subDir("backups"), id, "saved");
  mkdirSync(stage, { recursive: true });
  // Everything is downloaded and verified before the first change to the target.
  const { written, missing } = await materialise(p, stage, o);
  if (missing.length) { rmSync(join(subDir("backups"), id), { recursive: true, force: true }); throw new Error(`nothing was installed, because ${missing.length} file(s) could not be downloaded: ${missing.slice(0, 8).join("; ")}`); }
  const receipt: Receipt = { id, pack: p.id, target: root, at: new Date().toISOString(), added: [], replaced: [] };
  const save = (): void => writeFileSync(join(subDir("backups"), id, "receipt.json"), JSON.stringify(receipt, null, 2));
  save();
  for (const rel of [...new Set(written)]) {
    const t = inside(root, rel);
    for (let d = dirname(t); d !== root && d.startsWith(root + sep); d = dirname(d)) if (existsSync(d) && lstatSync(d).isSymbolicLink()) throw new Error(`${d} is a link; refusing to write through it. Run rollback ${id} to undo.`);
    if (existsSync(t)) {
      // Never overwrite settings the player may have changed.
      if (/(^|\/)config\//.test(rel)) continue;
      const b = join(saved, rel);
      mkdirSync(dirname(b), { recursive: true });
      copyFileSync(t, b);
      receipt.replaced.push(rel);
    } else receipt.added.push(rel);
    save();
    mkdirSync(dirname(t), { recursive: true });
    copyFileSync(join(stage, rel), `${t}.atlas-tmp`);
    renameSync(`${t}.atlas-tmp`, t);
  }
  rmSync(stage, { recursive: true, force: true });
  return receipt;
}
export function rollback(id: string): Receipt {
  if (!/^install_[a-z0-9]+$/.test(id)) throw new Error("not an install id");
  const base = join(subDir("backups"), id);
  const r = JSON.parse(readFileSync(join(base, "receipt.json"), "utf8")) as Receipt;
  for (const rel of r.replaced) copyFileSync(join(base, "saved", rel), inside(r.target, rel));
  for (const rel of r.added) rmSync(inside(r.target, rel), { force: true });
  return r;
}
