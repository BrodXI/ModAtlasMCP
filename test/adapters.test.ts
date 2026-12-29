import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { findGame } from "../src/games.ts";
import { pickAsset } from "../src/providers/assets.ts";
import { gamebanana } from "../src/providers/gamebanana.ts";
import { gitlab } from "../src/providers/gitlab.ts";
import { editions, frameworks } from "../src/providers/gta5mods.ts";
import { moddb } from "../src/providers/moddb.ts";
import { modworkshop } from "../src/providers/modworkshop.ts";
import { resetHosts } from "../src/util/http.ts";

function serve(t: import("node:test").TestContext, route: (url: URL) => unknown) {
  resetHosts();
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (u: unknown) => {
    const url = new URL(String(u));
    seen.push(decodeURIComponent(url.pathname + url.search));
    const r = route(url);
    if (r === undefined) return new Response("", { status: 404 });
    return typeof r === "string" ? new Response(r, { headers: { "content-type": "text/html" } }) : Response.json(r);
  });
  return seen;
}

test("the file a player installs is the primary one, not sources, checksums or the first upload", () => {
  assert.equal(pickAsset(["mod-1.0-sources.jar", "mod-1.0.jar.sha256", "mod-1.0.jar"]), 2);
  assert.equal(pickAsset(["Source code (zip)", "Menu.asi"]), 1);
  assert.equal(pickAsset([]), -1);
});
test("ModWorkshop pages its name lists within the API limit and reports template requirements", async (t) => {
  const seen = serve(t, (u) => {
    if (/\/(categories|tags)$/.test(u.pathname)) {
      assert.ok(Number(u.searchParams.get("limit")) <= 50);
      return u.searchParams.get("page") === "1" ? { data: [{ id: 1, name: "Maps" }], meta: { last_page: 2 } } : { data: [{ id: 2, name: "BLT" }], meta: { last_page: 2 } };
    }
    if (u.pathname.endsWith("/files")) return { data: [{ id: 5, name: "f.zip", file: "f.zip", size: 1, version: "1", created_at: "2026-01-01T00:00:00Z" }] };
    if (u.pathname === "/mods/9") return { id: 9, game_id: 1, name: "M", desc: "", short_desc: "", changelog: "", license: "", repo_url: null, downloads: 0, likes: 0, instructs_template: { dependencies: [{ mod_id: 7, name: "BeardLib", url: null, optional: false }] } };
    return { data: [] };
  });
  await modworkshop.search({ text: "x", limit: 3, category: "BLT" }, findGame("payday 2")!, {});
  assert.match(seen.at(-1)!, /category_id=2/);
  assert.deepEqual((await modworkshop.versions("9", {}))[0]!.dependencies.map((d) => d.uid), ["modworkshop:7"]);
});
test("GameBanana filters and sorts through the listing endpoint and refuses unknown sorts", async (t) => {
  const seen = serve(t, () => ({ _aMetadata: { _nRecordCount: 0 }, _aRecords: [] }));
  await gamebanana.search({ text: "hud", limit: 3, providerSort: "downloads" }, findGame("team fortress 2") ?? { ...findGame("skyrim")!, ids: { gamebanana: "297" } }, {});
  assert.match(seen.at(-1)!, /Mod\/Index\?.*Generic_MostDownloaded/);
  await assert.rejects(gamebanana.search({ text: "hud", limit: 3, providerSort: "size" }, findGame("skyrim")!, {}), /sorts by/);
});
test("a GitLab project that only tags still reports versions, without claiming a file", async (t) => {
  serve(t, (u) => (u.pathname.endsWith("/releases") ? [] : [{ name: "1.2.0", message: null, commit: { committed_date: "2026-01-02T00:00:00Z" } }]));
  const v = await gitlab.versions("a/b", {});
  assert.deepEqual(v.map((x) => [x.version, x.channel, x.files.length]), [["1.2.0", "unknown", 0]]);
});
test("a ModDB link resolves to its mod page, and a generic 200 page is not taken for a mod", async (t) => {
  const html = (path: string) => `<meta property="og:title" content="Sim Settlements mod for Fallout 4"><meta property="og:url" content="https://www.moddb.com/${path}"><a href="/games/fallout-4" itemprop="x">g</a>`;
  serve(t, (u) => (u.pathname === "/mods/sim-settlements" ? html("mods/sim-settlements") : u.pathname === "/mods/nothing" ? html("members") : ""));
  const found = await moddb.search({ text: "https://www.moddb.com/mods/sim-settlements", limit: 3 }, findGame("fallout 4")!, {});
  assert.deepEqual(found.map((m) => m.name), ["Sim Settlements"]);
  await assert.rejects(moddb.get("mods/nothing", {}), /no such ModDB page/);
});
test("GTA V editions and frameworks come only from what the page says", () => {
  assert.deepEqual(editions("Menu (Enhanced & Legacy)").sort(), ["Enhanced", "Legacy"]);
  assert.deepEqual(editions("Enhanced police lights"), []);
  assert.deepEqual(frameworks("Requirements: Script Hook V .NET and NativeUI.", "scripts/x").map((d) => d.name), ["Script Hook V .NET", "NativeUI"]);
  assert.deepEqual(frameworks("I love OpenIV.", "scripts/x"), []);
});
