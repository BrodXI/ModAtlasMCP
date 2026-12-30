import { home } from "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findGame } from "../src/games.ts";
import { scan } from "../src/local/scan.ts";
import { nexus } from "../src/providers/nexus.ts";
import { resetHosts } from "../src/util/http.ts";

const file = (fileId: number, category: string, date: number, extra: object = {}) => ({ fileId, name: `f${fileId}`, version: `${fileId}`, category, date, primary: 0, sizeInBytes: "10", description: null, changelogText: [`change ${fileId}`], totalDownloads: 1, uri: "u", ...extra });
function api(t: import("node:test").TestContext, seen: { query: string; variables: Record<string, unknown> }[] = []) {
  resetHosts();
  t.mock.method(globalThis, "fetch", async (_u: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
    seen.push(body);
    if (body.query.includes("game(domainName:$d)")) return Response.json({ data: { game: { id: 1 } } });
    if (body.query.includes("modFiles(")) return Response.json({ data: { modFiles: [file(1, "OLD_VERSION", 10), file(2, "MAIN", 20), file(3, "REMOVED", 30), file(4, "OPTIONAL", 25), file(5, "ARCHIVED", 5)] } });
    if (body.query.includes("modRequirements{nexusRequirements")) return Response.json({ data: { mod: { modRequirements: { nexusRequirements: { nodes: [{ modId: "7", modName: "Lib", notes: "", externalRequirement: false, url: "https://www.nexusmods.com/fixturegame/mods/7" }] }, dlcRequirements: [{ notes: null, gameExpansion: { name: "Far Harbor" } }] } } } });
    return Response.json({ data: { a: { nodes: [] }, b: { nodes: [] } } });
  });
  return seen;
}
test("files are ordered main first, removed ones are hidden, expansions are requirements and changelogs need no key", async (t) => {
  api(t);
  const v = await nexus.versions("fixturegame/9", {});
  assert.deepEqual(v.map((x) => x.id), ["2", "4", "1", "5"]);
  assert.deepEqual(v[0]!.dependencies.map((d) => [d.uid, d.name]), [["nexus:fixturegame/7", "Lib"], [null, "Far Harbor"]]);
  assert.match((await nexus.changelog!("fixturegame/9", {}))!, /^## 4 [\s\S]*change 2/);
});
test("requested category, tags and sort reach the query; unknown sorts are refused", async (t) => {
  const seen = api(t);
  await nexus.search({ text: "x", limit: 5, category: "Armour", tags: ["Lore", "English"], providerSort: "endorsements" }, findGame("skyrim")!, {});
  const v = seen.at(-1)!.variables as { a: Record<string, unknown>; s: unknown };
  assert.deepEqual(v.a.categoryName, [{ value: "Armour", op: "EQUALS" }]);
  assert.equal((v.a.tag as unknown[]).length, 2);
  assert.deepEqual(v.s, [{ endorsements: { direction: "DESC" } }]);
  await assert.rejects(nexus.search({ text: "x", limit: 5, providerSort: "name" }, findGame("skyrim")!, {}), /sorts by/);
  await assert.rejects(nexus.inspect!("file_dependencies", { locator: "skyrim/1" }, {}), /need a personal Nexus API key/);
});
test("a Vortex deployment links its mods to their Nexus pages", async () => {
  const dir = join(home, "vx");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "vortex.deployment.json"), JSON.stringify({ gameId: "skyrimse", files: [{ source: "SkyUI-12604-5-2-1507064606" }] }));
  const r = await scan(dir);
  assert.equal(r.mods[0]!.uid, "nexus:skyrimspecialedition/12604");
});

test("a name lookup asks for the letters inside titles as well as the usual filters", async (t) => {
  const real = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (_u: unknown, o?: RequestInit) => { sent.push(String(o?.body)); return new Response(JSON.stringify({ data: { a: { nodes: [] }, b: { nodes: [] } } }), { headers: { "content-type": "application/json" } }); }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; resetHosts(); });
  await nexus.search({ text: "CBBE", limit: 5, nameContains: true }, findGame("skyrim")!, {});
  const v = (JSON.parse(sent[0]!) as { variables: Record<string, Record<string, unknown>> }).variables;
  assert.deepEqual(v.n!.name, [{ value: "CBBE", op: "WILDCARD" }]);
  assert.ok(v.b!.description);
});
