import "./setup.ts";
import assert from "node:assert/strict";
import { test, beforeEach, afterEach } from "node:test";
import { Store, store, useStore } from "../src/db.ts";
import { gameByKey } from "../src/games.ts";
import { resetHosts } from "../src/util/http.ts";
import { ProviderError } from "../src/types.ts";
import { getCurseForgeAuthorKeyless, getCurseForgeKeyless, rememberCurseForgeLocator, searchCurseForgeKeyless, versionsCurseForgeKeyless } from "../src/providers/curseforge-keyless.ts";

const game = gameByKey("minecraft")!;
const url = "https://www.curseforge.com/minecraft/mc-mods/journeymap";
const project = {
  id: 32274, title: "JourneyMap", game: "minecraft", type: "Mods", urls: { curseforge: url }, summary: "A map", description: "<b>map</b>", categories: ["Map and Information"], downloads: { total: 12 }, members: [{ username: "Mysticdrew", title: "Owner" }], last_fetch: "2024-01-01T00:00:00Z", files: [
    { id: 90, name: "a.jar", display: "9", type: "beta", versions: ["Forge", "1.21.1"], uploaded_at: "2024-12-25T00:00:00Z", filesize: 123, downloads: 99 },
    { id: 91, name: "b.jar", display: "10", type: "release", versions: ["Fabric", "1.20.1"], uploaded_at: "2025-12-25T00:00:00Z", filesize: 124 },
  ]
};
const real = globalThis.fetch;
const seen: string[] = [];
beforeEach(() => { useStore(new Store(":memory:")); resetHosts(); seen.length = 0; });
afterEach(() => { globalThis.fetch = real; useStore(null); });
function stub(f: (u: URL) => unknown) {
  globalThis.fetch = async (u, init) => {
    const target = new URL(String(u)); seen.push(target.href);
    assert.equal(new Headers(init?.headers).get("x-api-key"), null);
    const p = f(target); return p instanceof Response ? p : Response.json(p);
  };
}
const err = (kind: string) => (e: unknown) => e instanceof ProviderError && e.kind === kind;

test("exact ID, canonical URL and qualified slug resolve through a fixed public endpoint", async () => {
  stub(() => project);
  for (const ref of ["32274", url, "minecraft/mc-mods/journeymap"]) { const r = await getCurseForgeKeyless(ref, {}); assert.equal(r.uid, "curseforge:32274"); assert.equal(r.extra.discoveryCoverage, "stale"); assert.equal(r.extra.sourceObservedAt, "2024-01-01T00:00:00.000Z"); }
  assert.deepEqual(seen.map(x => new URL(x).pathname), ["/32274", "/minecraft/mc-mods/journeymap", "/minecraft/mc-mods/journeymap"]);
  assert.equal(store().count("curseforge"), 0); assert.equal((store().q("select count(*) as n from http_cache").get() as { n: number ;}).n, 0);
});
test("reject foreign origins, traversal, internal pseudo-endpoints and non-project paths without a request", async () => {
  stub(() => { throw Error("unexpected"); });
  for (const ref of ["https://evil.test/minecraft/mc-mods/journeymap", "https://www.curseforge.com:999/minecraft/mc-mods/test", "https://evil.test@www.curseforge.com/minecraft/mc-mods/x", "minecraft/../author/test", "author/search/X", "https://www.curseforge.com/members/foo/projects", "minecraft/mc-mods/x%2fy", "minecraft/mc-mods/journeymap/files/100"]) await assert.rejects(getCurseForgeKeyless(ref, {}), err("unsupported"));
  assert.deepEqual(seen, []);
});
test("wrong ID, path/game mismatch and malformed data fail closed", async () => {
  stub(() => project); await assert.rejects(getCurseForgeKeyless("42", {}), err("bad_response"));
  await assert.rejects(getCurseForgeKeyless("wow/addons/journeymap", {}), err("bad_response"));
  stub(() => ({ id: 32274, files: [] })); await assert.rejects(getCurseForgeKeyless("32274", {}), err("bad_response"));
});
test("files are not trusted downloads; dependencies and unreliable metrics are unknown", async () => {
  stub(() => project); const v = await versionsCurseForgeKeyless(url, {});
  assert.equal(v[0]!.id, "91"); assert.equal(v[0]!.unread, true); assert.deepEqual(v[0]!.dependencies, []);
  assert.equal(v[1]!.files[0]!.url, null); assert.equal(v[1]!.downloads, null); assert.deepEqual(v[1]!.files[0]!.hashes, {});
  stub(() => ({ ...project, files: null })); await assert.rejects(versionsCurseForgeKeyless(url, {}), err("bad_response"));
});
test("version and loader must occur on the same file; missing evidence isn't an empty catalogue", async () => {
  stub(() => project); const rows = await searchCurseForgeKeyless({ text: url, limit: 5, loader: "fabric", gameVersion: "1.20.1" }, game, {});
  assert.equal(rows.length, 1); await assert.rejects(searchCurseForgeKeyless({ text: url, limit: 5, loader: "fabric", gameVersion: "1.21.1" }, game, {}), err("unsupported"));
});
test("explicit personal locators enable fuzzy search; no provider payload or silently remembered URLs", async () => {
  stub(() => project); await getCurseForgeKeyless(url, {}); assert.equal((store().q("select count(*) as n from kv").get() as { n: number ;}).n, 0);
  rememberCurseForgeLocator(url + "?utm_campaign=secret"); rememberCurseForgeLocator("minecraft/mc-mods/journeymap");
  const kv = JSON.stringify(store().q("select * from kv").all()); assert.doesNotMatch(kv, /secret|Mysticdrew|32274|Map and Information/); assert.equal((kv.match(/minecraft\/mc-mods\/journeymap/g) ?? []).length, 1);
  const rows = await searchCurseForgeKeyless({ text: "journyemap", limit: 3 }, game, {}); assert.equal(rows[0]?.id, "32274");
  assert.equal((await getCurseForgeKeyless("journeymap", {})).uid, "curseforge:32274");
});
test("a cold natural-language query does not pretend CFWidget supports global search", async () => {
  stub(() => { throw Error("unexpected"); }); await assert.rejects(searchCurseForgeKeyless({ text: "truly obscure village overhaul", limit: 8 }, game, {}), err("unsupported")); assert.equal(seen.length, 0);
});
test("public author lookup is partial, bounded, paginates and validates identity", async () => {
  const author = { id: 9422784, username: "MysticDrew", projects: [{ id: 32274, name: "JourneyMap" }, { id: 225341, name: "JourneyMap Server" }] }; stub(() => author);
  const result = await getCurseForgeAuthorKeyless("MysticDrew", {}, 1, 1);
  assert.equal(result.projects[0]?.id, 225341); assert.equal(result.discoveryCoverage, "partial"); assert.equal(result.totalKnown, 2); assert.equal(seen[0], "https://api.cfwidget.com/author/search/MysticDrew"); await assert.rejects(getCurseForgeAuthorKeyless("943", {}), err("bad_response"));
});
test("no retries or alternate routes on 403; already-cancelled search does no I/O", async () => {
  stub(() => new Response("Forbidden", { status: 403 })); await assert.rejects(getCurseForgeKeyless(url, {}), err("auth")); assert.equal(seen.length, 1);
  await assert.rejects(searchCurseForgeKeyless({ text: url, limit: 1 }, game, { signal: AbortSignal.abort() }), err("cancelled")); assert.equal(seen.length, 1);
});
test("same-name Modrinth project is not automatically the same project; explicit reciprocal links corroborate", async () => {
  const mr = "https://modrinth.com/mod/journeymap";
  let reciprocal = false; stub(u => u.hostname === "api.modrinth.com" ? { id: "A1234567", slug: "journeymap", title: "JourneyMap", body: "Download also: " + url } : { ...project, description: reciprocal ? mr : "other page" });
  await assert.rejects(getCurseForgeKeyless("modrinth:journeymap", {}), err("unsupported")); reciprocal = true;
  const r = await getCurseForgeKeyless("modrinth:journeymap", {}); assert.equal(r.id, "32274"); assert.match(JSON.stringify(r.extra.crossProviderEvidence), /reciprocal/i);
});

test("bounded personal pages do not skip entries; partial provider failures retain successes", async () => {
  const keys = Array.from({ length: 6 }, (_, i) => "minecraft/mc-mods/forest-" + i);
  keys.forEach(rememberCurseForgeLocator);
  stub(u => ({ ...project, id: 100 + Number(u.pathname.at(-1)), urls: { curseforge: "https://www.curseforge.com" + u.pathname } }));
  const q = { text: "forest", limit: 50 };
  const first = await searchCurseForgeKeyless(q, game, {});
  assert.equal(first.length, 4);
  const second = await searchCurseForgeKeyless({ ...q, page: 2 }, game, {});
  assert.equal(second.length, 2); assert.equal(new Set([...first, ...second].map(r => r.id)).size, 6);
  resetHosts();
  stub(u => u.pathname.endsWith("-1") ? new Response(null, { status: 429 }) : ({ ...project, id: 111, urls: { curseforge: "https://www.curseforge.com" + u.pathname } }));
  const partial = await searchCurseForgeKeyless(q, game, {}); assert.equal(partial.length, 1);
  assert.match(String(partial[0]!.extra.discoveryNote), /rate_limit/);
});
test("non-Minecraft project paths keep their own game and do not leak into another game's results", async () => {
  const path = "wow/addons/example"; const wow = { ...game, key: "wow", ids: { curseforge: "wow" } };
  stub(() => ({ ...project, id: 876, title: "Example", game: "wow", urls: { curseforge: "https://www.curseforge.com/" + path } }));
  const rows = await searchCurseForgeKeyless({ text: path, limit: 1 }, wow, {}); assert.equal(rows[0]?.game, "wow");
  await assert.rejects(searchCurseForgeKeyless({ text: path, limit: 1 }, game, {}), err("unsupported"));
});
test("a denied exact lookup never returns a bookmark as a successful offline result", async () => {
  rememberCurseForgeLocator(url); stub(() => new Response("no", { status: 403 }));
  await assert.rejects(searchCurseForgeKeyless({ text: "journyemap", limit: 5 }, game, {}), err("auth"));
  assert.equal(seen.length, 1);
});
test("duplicate slugs across games are ambiguous, not silently resolved", async () => {
  rememberCurseForgeLocator("minecraft/mc-mods/example"); rememberCurseForgeLocator("wow/addons/example");
  await assert.rejects(getCurseForgeKeyless("example", {}), err("unsupported")); assert.equal(seen.length, 0);
});
test("when exact matches are absent partial discovery reports unavailable", async () => {
  stub(() => new Response("not found", { status: 404 }));
  await assert.rejects(searchCurseForgeKeyless({ text: "journeymap", limit: 10 }, game, {}), err("unsupported")); assert.equal(seen[0], "https://api.cfwidget.com/minecraft/mc-mods/journeymap");
});
test("do not resolve cross-platform matches from third-party-domain suffixes or blank names", async () => {
  const ref = "modrinth:atlas123"; stub(() => ({ id: "atlas123", slug: "atlas123", title: "JourneyMap", body: "https://www.curseforge.com.evil.test/minecraft/mc-mods/journeymap" }));
  await assert.rejects(getCurseForgeKeyless(ref, {}), err("unsupported")); assert.equal(seen.length, 1);
});

test("category and class filters never silently broaden; unobservable filters/sorts refuse before I/O", async () => {
  stub(()=>project);
  assert.equal((await searchCurseForgeKeyless({text:url,limit:3,classId:"mc-mods",category:"Map and Information"},game,{})).length,1);
  await assert.rejects(searchCurseForgeKeyless({text:url,limit:1,classId:"modpacks"},game,{}),err("unsupported"));
  await assert.rejects(searchCurseForgeKeyless({text:url,limit:1,category:"Libraries"},game,{}),err("unsupported"));
  const n=seen.length;
  for(const filter of [{classId:"6"},{category:"123"},{providerSort:"rating"},{platform:"Quest"}])
    await assert.rejects(searchCurseForgeKeyless({text:url,limit:1,...filter},game,{}),err("unsupported"));
  assert.equal(seen.length,n);
});
test("numeric Core game IDs do not eliminate bookmarked slugs; optional canonical slug permits aliases", async () => {
  const key="wow/addons/forest-map";rememberCurseForgeLocator(key);
  const wow={...game,key:"world-of-warcraft",ids:{curseforge:"1"},curseforgeSlug:"wow"};
  stub(()=>({...project,game:"wow",urls:{curseforge:"https://www.curseforge.com/"+key},files:[{...project.files[0],versions:["Retail","Classic","Client","Server"]}]}));
  const [r]=await searchCurseForgeKeyless({text:"forest-map",limit:3,gameVersion:"Classic"},wow,{});
  assert.equal(r?.game,"world-of-warcraft");assert.deepEqual(r.gameVersions,["Retail","Classic"]);
  const [v]=await versionsCurseForgeKeyless(key,{});assert.deepEqual(v?.gameVersions,["Retail","Classic"]);
  assert.equal((await searchCurseForgeKeyless({text:"forest-map",limit:3},{...game,key:"wow",ids:{curseforge:"1"}},{}))[0]?.game,"wow");
});
