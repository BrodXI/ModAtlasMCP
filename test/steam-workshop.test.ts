import "./setup.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { findGame, gameByKey } from "../src/games.ts";
import { importPack } from "../src/pack/import.ts";
import { editPack } from "../src/pack/build.ts";
import { exportPack } from "../src/pack/export.ts";
import { patience } from "../src/pack/workshop.ts";
import { expandCollection, flattenCollections, resetSteam, steam, workshopId, workshopRole } from "../src/providers/steam.ts";
import { itemPage, pageDate, steamId64 } from "../src/providers/steam-pages.ts";
import { createServer } from "../src/server.ts";
import { resetHosts } from "../src/util/http.ts";
import { store } from "../src/db.ts";

interface Fake {
  title?: string; app?: number; tags?: string[]; needs?: string[]; updated?: number; desc?: string;
  /** Present for collections: [child id, is a collection]. */
  kids?: [string, boolean][];
  /** The API says "not found" although the page is public. */
  pageOnly?: boolean;
}
const OWNER = "76561198072670107", ACCOUNT = "112404379";
const EMPTY = '<title>Steam Community :: Error</title><script type="application/json">{"route":"/sharedfiles/filedetails/"}</script>';
function page(id: string, f: Fake, world: Record<string, Fake>): string {
  const kids = f.kids ? `<div class="detailBox"><div class="workshopItemDescriptionTitle">Items<span class="childCount">(${f.kids.filter((k) => !k[1]).length})</span></div><div class="collectionChildren">${f.kids.map(([k, c]) => `<div id="sharedfile_${k}" class="${c ? "workshopItemPreviewHolder " : "collectionItem"}"><div class="workshopItemTitle">${world[k]?.title ?? "Gone item"}</div><div class="workshopItemAuthor">Created by <span class="workshopItemAuthorName"><a href="https://steamcommunity.com/profiles/76561198000000001/x">Child Author</a></span></div></div>`).join("")}</div></div>` : "";
  const needs = f.needs?.length ? `<div class="requiredItemsContainer" id="RequiredItems">${f.needs.map((n) => `<a href="https://steamcommunity.com/workshop/filedetails/?id=${n}"><div class="requiredItem">${world[n]?.title ?? "Old base"}</div></a>`).join("")}</div><div class="panel"></div>` : "";
  return `<title>Steam Workshop::${f.title}</title><div class="breadcrumbs"><a href="https://steamcommunity.com/app/${f.app ?? 4000}">Game</a><a href="https://steamcommunity.com/profiles/${OWNER}/myworkshopfiles/?appid=4000">Arctic's Workshop</a></div><div class="workshopItemTitle">${f.title}</div>${kids}${needs}<div class="creatorsBlock"><div data-miniprofile="${ACCOUNT}"><div class="friendBlockContent">Arctic<br></div></div></div><div class="panel"><table class="stats_table"><tr><td>1,234</td><td>Unique Visitors</td></tr><tr><td>99</td><td>Current Subscribers</td></tr><tr><td>7</td><td>Current Favorites</td></tr></table></div><div class="numRatings">1,408 ratings</div><div class="detailsStatLeft">Posted </div><div class="detailsStatRight">Jun 15, 2020 @ 12:04am</div><div class="workshopItemDescription" id="highlightContent"><div>${f.desc ?? "About"}</div> after</div>`;
}
/** A Steam that answers like the real one did on 2026-12-29, including HTTP 500 for items it will not show. */
function fakeSteam(t: TestContext, world: Record<string, Fake>, o: { refusePages?: number } = {}): { calls: string[] } {
  resetHosts(); resetSteam();
  const calls: string[] = [];
  let refuse = o.refusePages ?? 0;
  t.mock.method(globalThis, "fetch", async (u: unknown, init?: RequestInit) => {
    const url = new URL(String(u)), body = new URLSearchParams(String(init?.body ?? ""));
    calls.push(`${url.pathname}${url.search}`);
    const ids = [...body].filter(([k]) => k.startsWith("publishedfileids")).map(([, v]) => v);
    if (url.pathname.includes("GetPublishedFileDetails")) return Response.json({ response: { publishedfiledetails: ids.map((id) => {
      const f = world[id];
      return !f || f.pageOnly ? { publishedfileid: id, result: 9 } : { publishedfileid: id, result: 1, title: f.title, creator: OWNER, creator_app_id: f.kids ? 766 : 4000, consumer_app_id: f.app ?? 4000, time_created: 1, time_updated: f.updated ?? 2, subscriptions: f.kids ? 0 : 10, lifetime_subscriptions: f.kids ? 0 : 20, favorited: 3, views: 4, description: f.desc ?? "About", tags: (f.tags ?? []).map((tag) => ({ tag })) };
    }) } });
    if (url.pathname.includes("GetCollectionDetails")) return Response.json({ response: { collectiondetails: ids.map((id) => (world[id]?.kids && !world[id]!.pageOnly ? { publishedfileid: id, result: 1, children: world[id]!.kids!.map(([k, c], n) => ({ publishedfileid: k, sortorder: n, filetype: c ? 2 : 0 })) } : { publishedfileid: id, result: 9 })) } });
    if (url.pathname === "/sharedfiles/filedetails/") {
      if (refuse > 0) { refuse--; return new Response("slow down", { status: 429 }); }
      const id = url.searchParams.get("id")!, f = world[id];
      return f ? new Response(page(id, f, world)) : new Response(EMPTY, { status: 500 });
    }
    return new Response("", { status: 404 });
  });
  return { calls };
}

test("Workshop links and ids keep every digit", () => {
  for (const s of ["3850430107", "steam:3850430107", "https://steamcommunity.com/sharedfiles/filedetails/?id=3850430107&searchtext=x", "steamcommunity.com/workshop/filedetails/?id=3850430107", "https://steamcommunity.com/sharedfiles/filedetails/3850430107", "steam://url/CommunityFilePage/3850430107"]) assert.equal(workshopId(s), "3850430107", s);
  assert.equal(workshopId("18446744073709551615"), "18446744073709551615");
  for (const s of ["18446744073709551616", "0", "modrinth:AANobbMI", "https://evil.example/sharedfiles/filedetails/?id=1", "https://steamcommunity.com/id/someone", "pack.mrpack", "019RFJT4v8aKhdbB"]) assert.equal(workshopId(s), null, s);
  assert.equal(steamId64(ACCOUNT), OWNER);
});

test("page dates are Pacific time, and a date without a year is never in the future", () => {
  assert.equal(pageDate("Jun 15, 2020 @ 12:04am"), "2020-06-15T07:04:00.000Z");
  assert.equal(pageDate("Jan 8, 2025 @ 11:20am"), "2025-01-08T19:20:00.000Z");
  assert.equal(pageDate("Apr 29 @ 4:56am", new Date("2026-12-29T00:00:00Z")), "2026-04-29T11:56:00.000Z");
  assert.equal(pageDate("Dec 30 @ 1:00pm", new Date("2026-01-02T00:00:00Z")), "2025-12-30T21:00:00.000Z");
});

test("item page: description survives nested blocks, statistics are read", () => {
  const p = itemPage(page("1", { title: "Thing", desc: "<div>one <div>two</div></div>" }, {}))!;
  assert.match(p.description, /two[\s\S]*after/);
  assert.deepEqual([p.subscribers, p.favorites, p.visitors, p.ratings, p.owner?.name], [99, 7, 1234, 1408, "Arctic"]);
});

test("roles come from tags, titles and requirements, not from guesses", () => {
  const role = (name: string, tags: string[], requires: number | null, desc = "") => workshopRole({ name, tags, requires, desc })?.role ?? null;
  assert.equal(role("[ArcCW] Arctic's Customizable Weapons (Base)", ["Weapon"], 0), "framework");
  assert.equal(role("ARC9 Weapon Base", ["Weapon"], null), "framework");
  assert.equal(role("[ArcCW] M9K Extras Pack", ["Weapon"], 2), "extension");
  assert.equal(role("Brita Armor Insulation Fix", [], 1), "extension");
  assert.equal(role("[ArcCW] Modern Warfare 2", ["Weapon"], 1), "weapon");
  assert.equal(role("Military Base", ["map"], 0), "map");
  assert.equal(role("Zombie SNPCs", ["NPC"], 1), "npc");
  assert.equal(role("Gun sounds", ["Sounds"], 0), "asset");
  assert.equal(role("Something", [], null), null);
});

test("a removed item is an answer: no retries, no cache, and the site is not paused", async (t) => {
  const s = fakeSteam(t, { "700001": { title: "Alive" } });
  for (let i = 0; i < 8; i++) await assert.rejects(steam.get(`70010${i}`, {}), /not publicly available/);
  assert.equal(s.calls.filter((c) => c.startsWith("/sharedfiles")).length, 8);
  assert.equal((await steam.get("700001", {})).name, "Alive");
});

test("an item the API withholds is read from its public page", async (t) => {
  fakeSteam(t, { "700201": { title: "Hidden from API", pageOnly: true, tags: ["Addon"] } });
  const m = await steam.get("700201", {});
  assert.deepEqual([m.name, m.author, m.downloads, m.extra.subscribers, m.extra.pageOnly], ["Hidden from API", "Arctic", null, 99, true]);
});

const nested: Record<string, Fake> = {
  "800000": { title: "Root", kids: [["800001", false], ["800010", true], ["800001", false], ["800099", false]] },
  "800010": { title: "Sub", kids: [["800002", false], ["800001", false], ["800000", true], ["800020", true]] },
  "800020": { title: "Deep", kids: [["800003", false]] },
  "800001": { title: "Addon A", needs: ["800005", "800098"] },
  "800002": { title: "Addon B", needs: ["800005"] },
  "800003": { title: "Addon C", needs: ["800002"] },
  "800005": { title: "Weapon Base", tags: ["Weapon"] },
};
test("nested collections open once each; repeats, loops and missing items are reported", async (t) => {
  fakeSteam(t, nested);
  const c = await expandCollection("800000", {});
  assert.deepEqual(c.items.map((i) => i.mod.id), ["800001", "800002", "800003"]);
  assert.deepEqual(c.collections.map((x) => x.name), ["Root", "Sub", "Deep"]);
  assert.equal(c.repeats, 2);
  assert.deepEqual(c.cycles, [["800000", "800010", "800000"]]);
  assert.deepEqual(c.missing.map((m) => [m.id, m.state]), [["800099", "unavailable"]]);
  assert.deepEqual(await flattenCollections(["modrinth:x", "steam:800010", "steam:800005"]), ["modrinth:x", "steam:800002", "steam:800001", "steam:800003", "steam:800005"]);
});

test("importing adds required items, keeps what needs a removed one, and says so", async (t) => {
  fakeSteam(t, nested);
  const p = await importPack("https://steamcommunity.com/sharedfiles/filedetails/?id=800000");
  assert.deepEqual(p.entries.map((e) => e.uid.slice(6)).sort(), ["800001", "800002", "800003", "800005"]);
  assert.deepEqual(p.entries.filter((e) => e.role === "dependency").map((e) => e.name), ["Weapon Base"]);
  assert.ok(p.entries.findIndex((e) => e.uid === "steam:800005") < p.entries.findIndex((e) => e.uid === "steam:800001"));
  assert.ok(p.findings.some((f) => f.type === "missing-dependency" && f.level === "confirmed" && /800098/.test(f.detail)));
  assert.ok(p.external.some((x) => /800098/.test(x.name)));
  const text = p.changes.join("\n");
  for (const re of [/not publicly available any more: Gone item \(steam:800099\)/, /2 repeated/, /link in a circle: Root > Sub > Root/, /added 1 required/]) assert.match(text, re);
});

test("a saved Workshop pack follows its items when authors update them", async (t) => {
  const world: Record<string, Fake> = { "810000": { title: "Set", kids: [["810001", false]] }, "810001": { title: "Addon", updated: 100 } };
  fakeSteam(t, world);
  const p = await importPack("810000");
  world["810001"]!.updated = 200;
  resetSteam(); store().db.exec("DELETE FROM http_cache");
  const q = await editPack(p, gameByKey(p.game)!, { remove: [] });
  assert.deepEqual(q.entries.map((e) => e.uid), ["steam:810001"]);
});

test("a game without its own entry can still be imported, reopened and exported", async (t) => {
  fakeSteam(t, { "820000": { title: "Set", app: 4920, kids: [["820001", false]] }, "820001": { title: "Addon", app: 4920 } });
  const p = await importPack("820000");
  assert.equal(p.game, "steam-4920");
  assert.ok((await exportPack(p, gameByKey(p.game)!, {})).files.length);
});

test("an import waits out a rate limit instead of leaving requirements unread", async (t) => {
  fakeSteam(t, { "830000": { title: "Set", kids: [["830001", false]] }, "830001": { title: "Addon", needs: ["830002"] }, "830002": { title: "Base" } }, { refusePages: 3 });
  const was = patience.pauseMs;
  resetHosts();
  patience.pauseMs = 5;
  t.after(() => { patience.pauseMs = was; });
  const notes: string[] = [];
  // Forgetting the host state stands in for the minute passing.
  const p = await importPack("830000", { onProgress: (n) => { notes.push(n); if (n.startsWith("waiting")) resetHosts(); } });
  assert.equal(p.entries.length, 2);
  assert.ok(notes.some((n) => n.startsWith("waiting")));
});

test("the tools expose import and collection reads", async (t) => {
  fakeSteam(t, nested);
  const c = new Client({ name: "t", version: "1" }); const [a, b] = InMemoryTransport.createLinkedPair(); await Promise.all([createServer().connect(a), c.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => (await c.callTool({ name, arguments: args })).content instanceof Array ? ((await c.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text : "";
  assert.match(await call("manage_providers", { action: "inspect", provider: "steam", operation: "collection", provider_args: { locator: "800000", limit: 2 } }), /"items": 3[\s\S]*"pages": 2/);
  assert.match(await call("modpack", { action: "import", source: "800000" }), /Root[\s\S]*4 mods/);
  assert.match(await call("modpack", { action: "import", source: "nonsense" }), /Workshop collection URL or ID/);
});

test("unsupported sorts are refused", async () => {
  await assert.rejects(steam.search({ text: "x", limit: 1, providerSort: "best" }, findGame("gmod")!, {}), /sorts are/);
});
