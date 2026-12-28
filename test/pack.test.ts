import { home } from "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { loadOrder, solve } from "../src/pack/solver.ts";
import { usableVersions } from "../src/pack/build.ts";
import { exportPack } from "../src/pack/export.ts";
import { lockfile, type Pack, type PackEntry } from "../src/pack/model.ts";
import { findGame } from "../src/games.ts";
import { bisect, installPack, layoutBepInEx, packClosure, rollback, runAndWatch } from "../src/local/runtime.ts";
import { scan } from "../src/local/scan.ts";
import { subDir } from "../src/util/paths.ts";
import type { VersionRecord } from "../src/types.ts";

type D = [string, string?];
const V = (v: string, deps: D[] = [], bad: string[] = [], o: Partial<VersionRecord> = {}): VersionRecord => ({ id: v, version: v, publishedAt: null, channel: "release", gameVersions: [], loaders: [], files: [], downloads: null, changelog: null, dependencies: [...deps.map(([u, r]) => ({ uid: u, name: u, kind: "required" as const, range: r ?? null })), ...bad.map((u) => ({ uid: u, name: u, kind: "incompatible" as const, range: null }))], ...o });
const world = (w: Record<string, VersionRecord[]>) => ({ candidates: async (u: string) => w[u] ?? [] });

test("solver steps back to an older version when the newest cannot fit", async () => {
  const s = await solve([{ uid: "a" }, { uid: "b" }], world({ a: [V("2", [["lib", ">=2"]]), V("1", [["lib", "<2"]])], b: [V("1", [["lib", "<2"]])], lib: [V("2.0"), V("1.5")] }));
  assert.equal(s.chosen.get("a")?.version, "1");
  assert.equal(s.chosen.get("lib")?.version, "1.5");
  assert.equal(s.dropped.length, 0);
});
test("solver drops one side of a true conflict and says why; pinned roots survive", async () => {
  const s = await solve([{ uid: "keep", fixed: true }, { uid: "foe" }], world({ keep: [V("1", [], ["foe"])], foe: [V("1")] }));
  assert.ok(s.chosen.has("keep"));
  assert.equal(s.dropped[0]?.uid, "foe");
  assert.ok(s.dropped[0]!.reason.length > 5);
});
test("solver reports a dependency that does not exist", async () => {
  const s = await solve([{ uid: "a" }], world({ a: [V("1", [["ghost"]])] }));
  assert.equal(s.dropped[0]?.uid, "a");
});
test("solver handles 500 interlinked mods quickly", async () => {
  const w: Record<string, VersionRecord[]> = {};
  for (let i = 0; i < 500; i++) w[`m${i}`] = [V("2", i > 5 ? [[`m${i % 5}`, ">=1"], [`m${i - 1}`]] : []), V("1")];
  const t = performance.now();
  const s = await solve(Object.keys(w).map((uid) => ({ uid })), world(w));
  assert.equal(s.chosen.size, 500);
  assert.ok(performance.now() - t < 5000);
});
test("load order puts dependencies first and survives cycles", () => {
  const d: Record<string, string[]> = { a: ["b"], b: ["c"], c: [], x: ["y"], y: ["x"] };
  const r = loadOrder(Object.keys(d), (u) => d[u]!);
  assert.ok(r.indexOf("c") < r.indexOf("b") && r.indexOf("b") < r.indexOf("a"));
  assert.equal(r.length, 5);
});
test("stable beats newer beta; wrong game version is out", () => {
  const r = usableVersions([V("3", [], [], { channel: "beta", gameVersions: ["1.21.1"] }), V("2", [], [], { gameVersions: ["1.21.1"] }), V("1", [], [], { gameVersions: ["1.20"] })], "1.21.1", null);
  assert.deepEqual(r.map((v) => v.version), ["2", "3"]);
});

const jar = Buffer.from(zipSync({ "fabric.mod.json": strToU8('{"schemaVersion":1,"id":"demo","version":"1"}') }));
const hash = (a: string): string => createHash(a).update(jar).digest("hex");
const entry = (id: string, o: Partial<PackEntry> = {}): PackEntry => ({ uid: `modrinth:${id}`, name: id, author: "t", provider: "modrinth", url: "https://modrinth.com/mod/x", kind: "mod", role: "pick", category: "x", version: { id: "v1", version: "1.0", publishedAt: null, latest: true, file: { filename: `${id}.jar`, url: `https://cdn.modrinth.com/data/${id}/${id}.jar`, size: jar.length, primary: true, hashes: { sha1: hash("sha1"), sha512: hash("sha512") } } }, dependsOn: [], requiredBy: [], clientSide: "required", serverSide: "required", score: 1, confidence: null, reasons: [], ...o } as PackEntry);
const pack = (e: PackEntry[]): Pack => ({ id: "pack_test", name: "T", game: "minecraft", gameVersion: "1.21.1", loader: "fabric", loaderVersion: "0.20.1", experience: "x", createdAt: "", updatedAt: "", entries: e, findings: [], verdict: { level: "unknown", summary: "" }, changes: [], alternatives: {}, external: [], shortfall: null, exclude: [] });
/** Puts the file where the downloader looks first, so no network is involved. */
const seed = (e: PackEntry): void => writeFileSync(join(subDir("downloads"), createHash("sha256").update(e.version.file!.url!).digest("hex").slice(0, 32)), jar);

test("mrpack export validates, and refuses to embed unknown hosts", async () => {
  const bad = entry("evil");
  bad.version.file!.url = "https://evil.example/x.jar";
  const r = await exportPack(pack([entry("one"), bad]), findGame("minecraft")!, { dir: join(home, "out") });
  assert.ok(r.checks.every((c) => c.ok), JSON.stringify(r.checks));
  assert.equal(r.skipped[0]?.name, "evil");
  assert.ok(r.files.every((f) => existsSync(f)));
});
test("lockfile is identical for identical content", () => {
  assert.equal(lockfile(pack([entry("one")])).sha256, lockfile({ ...pack([entry("one")]), updatedAt: "later" }).sha256);
});
test("thunderstore layout follows r2modman", () => {
  assert.deepEqual(layoutBepInEx("T-M-1", ["manifest.json", "M.dll", "BepInEx/plugins/N.dll", "config/M.cfg"], "bepinex").map((x) => x[1]), ["BepInEx/plugins/T-M-1/M.dll", "BepInEx/plugins/T-M-1/N.dll", "BepInEx/config/M.cfg"]);
});
test("install backs up what it replaces and rollback restores it exactly", async () => {
  const dir = join(home, "game");
  mkdirSync(join(dir, "mods"), { recursive: true });
  writeFileSync(join(dir, "mods", "one.jar"), "original");
  writeFileSync(join(dir, "mods", "mine.jar"), "untouched");
  const es = [entry("one"), entry("two")];
  es.forEach(seed);
  const r = await installPack(pack(es), dir, {});
  assert.deepEqual([r.replaced.length, r.added.length], [1, 1]);
  assert.ok(readFileSync(join(dir, "mods", "one.jar")).equals(jar));
  const s = await scan(dir);
  assert.equal(s.mods.length, 3);
  rollback(r.id);
  assert.equal(readFileSync(join(dir, "mods", "one.jar"), "utf8"), "original");
  assert.ok(!existsSync(join(dir, "mods", "two.jar")));
  assert.equal(readFileSync(join(dir, "mods", "mine.jar"), "utf8"), "untouched");
});
test("install changes nothing when a download is unavailable", async () => {
  const dir = join(home, "game2");
  mkdirSync(dir);
  const e = entry("gone");
  e.version.file!.url = "https://evil.example/gone.jar";
  await assert.rejects(installPack(pack([e]), dir, {}), /nothing was installed/);
  assert.ok(!existsSync(join(dir, "mods")));
});
test("bisect finds a pair that only fails together, with dependencies kept", async () => {
  const p = pack(["a", "b", "c", "d", "e", "f", "g"].map((x) => entry(x, x === "f" ? { dependsOn: ["modrinth:lib"] } : {})).concat(entry("lib", { role: "dependency" })));
  const seen: Set<string>[] = [];
  const r = await bisect(p.entries.filter((e) => e.role === "pick").map((e) => e.uid), packClosure(p), async (s) => { seen.push(s); return s.has("modrinth:b") && s.has("modrinth:f") && "pair"; });
  assert.equal(r.runs, seen.length);
  assert.deepEqual(r.culprits.sort(), ["modrinth:b", "modrinth:f"]);
  assert.ok(seen.filter((s) => s.has("modrinth:f")).every((s) => s.has("modrinth:lib")));
});
test("bisect is not fooled by a different failure that appears only in subsets", async () => {
  const p = pack(["a", "b", "c", "d"].map((x) => entry(x)));
  const r = await bisect(p.entries.map((e) => e.uid), packClosure(p), async (s) => (s.has("modrinth:d") ? "real crash" : s.has("modrinth:a") && !s.has("modrinth:b") ? "missing library" : false));
  assert.deepEqual(r.culprits, ["modrinth:d"]);
});
test("watcher tells start, crash, silence and unaccepted EULA apart, and hides keys from mods", async () => {
  process.env.FAKE_API_KEY = "sekrit";
  const run = (js: string, s = 10) => runAndWatch({ cmd: process.execPath, args: ["-e", js], cwd: home, logs: [], success: /Done \(1s\)!/, stop: "stop" }, s, []);
  const [ok, crash, slow, eula, env] = await Promise.all([run("console.log('Done (1s)!');process.stdin.on('data',()=>process.exit(0))"), run("console.error('Exception in thread main');process.exit(1)"), run("setInterval(()=>{},1000)", 2), run("console.log('You need to agree to the EULA in order to run the server.')"), run("console.log('k='+process.env.FAKE_API_KEY);process.exit(1)")]);
  assert.deepEqual([ok.outcome, crash.outcome, slow.outcome, eula.outcome], ["started", "crashed", "timeout", "loaded-until-eula"]);
  assert.match(env.logTail, /k=undefined/);
});
