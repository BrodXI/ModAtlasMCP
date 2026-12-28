import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { allowedDownload, openZipBuffer } from "../src/analysis/zip.ts";
import { inspectZip } from "../src/analysis/inspect.ts";
import { analyse, verdict, type Item } from "../src/analysis/compat.ts";
import { findGame } from "../src/games.ts";
import { record } from "../src/providers/base.ts";
import { diagnose } from "../src/local/crash.ts";

const mc = findGame("minecraft")!;
const jar = async (meta: object, extra: Record<string, Uint8Array> = {}) => inspectZip(await openZipBuffer(Buffer.from(zipSync({ "fabric.mod.json": strToU8(JSON.stringify({ schemaVersion: 1, ...meta })), ...extra }))));
const item = async (id: string, meta: object): Promise<Item> => ({ uid: `modrinth:${id}`, mod: record({ provider: "modrinth", id, game: "minecraft", name: id, url: "https://x" }), version: null, artifact: await jar({ id, version: "1.0.0", ...meta }) });
const o = { game: mc, gameVersion: "1.21.1", loader: "fabric" };

test("downloads are only read from known https hosts", () => {
  assert.ok(allowedDownload("https://cdn.modrinth.com/data/x/y.jar"));
  for (const u of ["http://cdn.modrinth.com/x", "https://evil.example/x.jar", "https://cdn.modrinth.com.evil.example/x", "https://127.0.0.1/x", "file:///etc/passwd"]) assert.ok(!allowedDownload(u), u);
});
test("a zip that lies about its size is rejected, not expanded", async () => {
  const z = Buffer.from(zipSync({ "fabric.mod.json": new Uint8Array(5_000_000) }, { level: 9 }));
  const c = z.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  z.writeUInt32LE(10, c + 24);
  const a = await openZipBuffer(z);
  await assert.rejects(a.read("fabric.mod.json"));
});
test("fabric metadata, including the almost-JSON real mods ship", async () => {
  const raw = '{\n "schemaVersion":1, "id":"demo", "version":"2.0", // note\n "description":"two\nlines",\n "depends":{"fabric-api":"*","minecraft":">=1.21"},\n}';
  const a = await inspectZip(await openZipBuffer(Buffer.from(zipSync({ "fabric.mod.json": strToU8(raw) }))));
  assert.equal(a.ids[0]?.id, "demo");
  assert.equal(a.deps.filter((d) => d.relation === "required").length, 2);
});
test("declared conflict is confirmed", async () => {
  const f = analyse([await item("a", { breaks: { b: "*" } }), await item("b", {})], o);
  assert.ok(f.some((x) => x.level === "confirmed"));
});
test("missing and mismatched dependencies are confirmed; a satisfied one is silent", async () => {
  assert.ok(analyse([await item("a", { depends: { lib: ">=2" } })], o).some((x) => x.type === "missing-dependency"));
  assert.ok(analyse([await item("a", { depends: { lib: ">=2" } }), await item("lib", {})], o).some((x) => x.level === "confirmed"));
  assert.equal(analyse([await item("a", { depends: { lib: ">=1" } }), await item("lib", {})], o).length, 0);
});
test("wrong Minecraft version is confirmed", async () => {
  assert.ok(analyse([await item("a", { depends: { minecraft: "~1.20.1" } })], o).some((x) => x.level === "confirmed"));
});
test("shared patch targets are overlap and never decide the verdict", async () => {
  const a = await item("a", {}), b = await item("b", {});
  for (const i of [a, b]) i.artifact!.patches = ["render", "tick", "draw"].map((m) => ({ target: "net.minecraft.Game", method: m, how: "Inject" }));
  const f = analyse([a, b], o);
  assert.deepEqual([...new Set(f.map((x) => x.level))], ["overlap"]);
  assert.equal(verdict([a, b], f).level, "declared-compatible");
});
test("two whole-method overwrites are likely, not confirmed", async () => {
  const a = await item("a", {}), b = await item("b", {});
  for (const i of [a, b]) i.artifact!.patches = [{ target: "net.minecraft.Game", method: "tick", how: "Overwrite" }];
  assert.equal(analyse([a, b], o)[0]?.level, "likely");
});
test("no metadata means unknown, not compatible", async () => {
  const i = await item("a", {});
  i.artifact = null;
  assert.equal(verdict([i], []).level, "unknown");
});
test("fabric crash: loader's own statement is reported and private paths removed", () => {
  const r = diagnose(`---- Minecraft Crash Report ----\nC:\\Users\\Jordan\\AppData\nnet.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!\n\t - Mod 'Frost' (frost) 1.0 requires version 2.0 or later of thermoo, which is missing!\n`, [{ name: "Frost", id: "frost" }]);
  assert.ok(r.stated.join(" ").includes("thermoo"));
  assert.ok(!JSON.stringify(r).includes("Jordan"));
});
test("a recommendation is not a cause; the failing entry point is", () => {
  const r = diagnose("[main/WARN]: Warnings were found!\n\t- Mod 'River Fishing' (riverfishing) 1.0.0 recommends any version of biomesoplenty, which is missing!\njava.lang.RuntimeException: Could not execute entrypoint stage 'server' due to errors, provided by 'snowaccumulation' at 'x.Y'!\nCaused by: java.lang.ClassCastException: nope\n", [{ name: "Snow Accumulation", id: "ntdDfWqY" }, { name: "River Fishing", id: "5acJO3EU" }]);
  assert.match(r.summary, /snowaccumulation/);
  assert.equal(r.suspects[0]?.mod, "Snow Accumulation");
  assert.ok(!r.suspects.some((x) => x.mod === "River Fishing"));
});
test("mixin failure points at the mod named in the stack", () => {
  const r = diagnose("[main/ERROR]: Mixin apply for mod coolrender failed coolrender.mixins.json:WorldMixin from mod coolrender -> net.minecraft.class_761: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException\n", [{ name: "Cool Render", id: "coolrender" }, { name: "Other", id: "other" }]);
  assert.equal(r.suspects[0]?.mod, "Cool Render");
});
