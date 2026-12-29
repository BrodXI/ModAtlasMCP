import { home } from "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { drawn } from "../src/analysis/compat.ts";
import { contentFolder, usableVersions } from "../src/pack/build.ts";
import { importMrpack, readMrpack } from "../src/pack/mrpack.ts";
import { facetsFor, modrinth, modrinthRef, projectTypes } from "../src/providers/modrinth.ts";
import { resetHosts } from "../src/util/http.ts";
import type { VersionRecord } from "../src/types.ts";

const q = (o: object = {}) => ({ text: "", ...o });
test("search asks only the catalogues the request is about", () => {
  assert.deepEqual(projectTypes(q()), ["mod", "datapack"]);
  assert.deepEqual(projectTypes(q({ kinds: ["resource"] })), ["resourcepack", "shader"]);
  assert.deepEqual(projectTypes(q({ kinds: ["modpack"] })), ["modpack"]);
  assert.deepEqual(projectTypes(q({ text: "warm shaders" })), ["mod", "datapack", "shader"]);
  assert.deepEqual(projectTypes(q({ kinds: ["mod", "tool", "map", "resource"] })), ["mod", "datapack", "resourcepack", "shader"]);
});
test("a mod loader never filters away content that has none", () => {
  assert.deepEqual(facetsFor(q({ kinds: ["resource"], loader: "fabric", gameVersion: "1.21.1" })), [["project_type:resourcepack", "project_type:shader"], ["versions:1.21.1"], ["categories:fabric", "project_type:resourcepack", "project_type:shader"]]);
  assert.deepEqual(facetsFor(q({ loader: "quilt", category: "World Gen", tags: ["utility"] }), "client_only").slice(1), [["categories:quilt", "categories:fabric", "project_type:datapack", "categories:datapack"], ["categories:world-gen"], ["categories:utility"], ["environment:client_only"]]);
  assert.equal(drawn(["iris", "optifine"]), true);
  assert.equal(drawn(["fabric"]), false);
  assert.equal(drawn([]), false);
  const v = (loaders: string[]) => ({ channel: "release", gameVersions: ["1.21.1"], loaders } as unknown as VersionRecord);
  assert.equal(usableVersions([v(["iris"]), v(["forge"])], "1.21.1", "fabric").length, 1);
  assert.equal(contentFolder(v(["minecraft"])), "resourcepacks");
  assert.equal(contentFolder(v(["iris"])), "shaderpacks");
  assert.equal(contentFolder(v(["fabric"])), null);
});
test("ids, slugs and page links resolve; other sites do not", () => {
  assert.equal(modrinthRef("modrinth:AANobbMI"), "AANobbMI");
  assert.equal(modrinthRef("https://modrinth.com/shader/complementary-reimagined/versions"), "complementary-reimagined");
  assert.throws(() => modrinthRef("https://example.com/mod/x"), /Modrinth id/);
});
test("inspect refuses arguments it would ignore and mixed hash kinds", async () => {
  await assert.rejects(modrinth.inspect!("gallery", { locator: "sodium", loader: "fabric" }, {}), /does not use loader/);
  await assert.rejects(modrinth.inspect!("identify", { hashes: ["a".repeat(40), "b".repeat(128)] }, {}), /one kind/);
  await assert.rejects(modrinth.search({ text: "x", limit: 1, providerSort: "name" }, null as never, {}), /sorts by/);
});

const sha1 = "a".repeat(40), sha512 = (c: string) => c.repeat(128);
const file = (path: string, c: string, url = "https://cdn.modrinth.com/data/x/f.jar") => ({ path, hashes: { sha1, sha512: sha512(c) }, downloads: [url], fileSize: 5 });
const archive = (index: object, extra: Record<string, Uint8Array> = {}) => zipSync({ "modrinth.index.json": strToU8(JSON.stringify(index)), ...extra });
const index = { formatVersion: 1, game: "minecraft", name: "P", versionId: "1", dependencies: { minecraft: "1.21.1", "fabric-loader": "0.16.0" }, files: [
  file("mods/known.jar", "b"), file("mods/private.jar", "c", "https://example.com/private.jar"), file("../escape.jar", "d"), file("C:/x.jar", "e"), file("mods\\..\\y.jar", "f"), { path: "mods/nohash.jar", hashes: {}, downloads: [], fileSize: 1 },
] };

test("an mrpack is validated, hostile paths are refused and overrides are only listed", () => {
  const ix = readMrpack(archive(index, { "overrides/config/a.toml": strToU8("a=1") }));
  assert.equal(ix.loader, "fabric");
  assert.deepEqual(ix.files.map((f) => f.path), ["mods/known.jar", "mods/private.jar"]);
  assert.equal(ix.problems.filter((p) => p.startsWith("unsafe path")).length, 3);
  assert.ok(ix.problems.some((p) => p.startsWith("missing sha1")));
  assert.ok(ix.problems.some((p) => p.startsWith("download host not allowed")));
  assert.deepEqual(ix.overrides, ["overrides/config/a.toml"]);
  assert.throws(() => readMrpack(zipSync({ "a.txt": strToU8("x") })), /modrinth\.index\.json/);
  assert.throws(() => readMrpack(archive({ ...index, game: "other" })), /unsupported/);
});
test("import recognises files by hash and names what is missing", async (t) => {
  resetHosts();
  const version = { id: "v1", project_id: "P1", version_number: "1.0", date_published: "2026-01-01T00:00:00Z", version_type: "release", game_versions: ["1.21.1"], loaders: ["fabric"], downloads: 1, changelog: null, dependencies: [{ project_id: "LIB", version_id: null, dependency_type: "required", file_name: null }], files: [{ url: "https://cdn.modrinth.com/data/P1/known.jar", filename: "known.jar", primary: true, size: 5, hashes: { sha1, sha512: sha512("b") } }] };
  const project = (id: string, title: string) => ({ id, slug: id, title, description: "d", body: "", categories: [], additional_categories: [], loaders: ["fabric"], game_versions: ["1.21.1"], downloads: 1, followers: 1, published: "2026-01-01T00:00:00Z", updated: "2026-01-01T00:00:00Z", license: { id: "MIT" }, client_side: "required", server_side: "optional", source_url: null, issues_url: null, status: "approved", project_type: "mod", versions: ["v1"] });
  t.mock.method(globalThis, "fetch", async (u: unknown) => {
    const url = new URL(String(u));
    if (url.pathname === "/v2/version_files") return Response.json({ [sha512("b")]: version });
    if (url.pathname === "/v2/projects") return Response.json((JSON.parse(url.searchParams.get("ids")!) as string[]).map((id) => project(id, id === "LIB" ? "Needed Library" : "Known Mod")));
    return new Response("no", { status: 404 });
  });
  const path = join(home, "in.mrpack");
  writeFileSync(path, archive(index));
  const p = await importMrpack(path, { verify: false });
  assert.deepEqual(p.entries.map((e) => [e.name, e.version.version, e.folder]), [["Known Mod", "1.0", undefined]]);
  assert.deepEqual(p.external.map((x) => x.name), ["private.jar", "Needed Library"]);
  assert.ok(p.changes.some((c) => c.startsWith("unsafe path")));
});
