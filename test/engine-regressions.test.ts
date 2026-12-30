import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Store, store, useStore } from "../src/db.ts";
import { filedUnder, matchListing, matchName } from "../src/discovery/names.ts";
import { buildIn, parseRequest } from "../src/discovery/concepts.ts";
import type { Ranked } from "../src/discovery/search.ts";
import { cover, dedupe, searchMods, type Mode } from "../src/discovery/search.ts";
import { searchText } from "../src/format.ts";
import { findGame } from "../src/games.ts";
import { offSetting, trimmable } from "../src/pack/build.ts";
import { record } from "../src/providers/base.ts";
import { PROVIDERS } from "../src/providers/index.ts";
import { createServer } from "../src/server.ts";
import { ProviderError, type ModRecord, type ProviderId, type ProviderQuery } from "../src/types.ts";

const mod = (provider: ProviderId, game: string, id: string, name: string, x: Partial<ModRecord> = {}): ModRecord =>
  record({ provider, game, id, name, url: "https://example.invalid/" + id, ...x });
/** Runs with one provider replaced by a canned one and an empty index. */
async function withProvider<T>(id: ProviderId, search: (q: ProviderQuery) => Promise<ModRecord[]>, f: () => Promise<T>): Promise<T> {
  const before = PROVIDERS[id], db = new Store(":memory:");
  useStore(db);
  PROVIDERS[id] = { ...before, auth: "none", indexed: false, search: async (q) => search(q) };
  try { return await f(); } finally { PROVIDERS[id] = before; useStore(null); db.close(); }
}
const find = (game: string, provider: ProviderId, query: string, mode: Mode = "exact") =>
  searchMods({ game: { ...findGame(game)!, ids: { [provider]: findGame(game)!.ids[provider] ?? "1" } }, providers: [provider], query, mode });

test("large SQLite row ids never reach a JavaScript number, whatever statement ran last", () => {
  const s = new Store(":memory:");
  try {
    s.db.exec("CREATE TABLE probe(x INTEGER PRIMARY KEY); INSERT INTO probe VALUES(9008161327415296)");
    // Node 26 throws from run() when this id is read as a number; older versions silently round it.
    for (const sql of ["WITH one AS (SELECT 1) UPDATE probe SET x=x WHERE 0", "/* note */ UPDATE probe SET x=x WHERE 0"]) assert.equal(typeof s.q(sql).run().lastInsertRowid, "bigint", sql);
    for (let rev = 0; rev < 4; rev++) s.putMods(Array.from({ length: 20 }, (_, i) => mod("modrinth", "minecraft", "9008161327415296" + i, "Sodium " + i, { summary: "revision " + rev })));
    assert.equal(s.getMod("modrinth:90081613274152967")?.id, "90081613274152967");
    assert.equal(JSON.parse(JSON.stringify(s.searchName("Sodium 7", {})[0])).provider, "modrinth");
  } finally { s.close(); }
});

test("a local index that cannot be written does not discard what the provider answered (Sodium, Menyoo)", async () => {
  const fail = () => { throw new RangeError("Value is too large to be represented as a JavaScript number: 9007749010554880"); };
  await withProvider("gta5mods", async () => [mod("gta5mods", "gta-v", "scripts/menyoo-2-0", "Menyoo 2.0 (Enhanced & Legacy)")], async () => {
    store().putMods = fail;
    const r = await find("gta v", "gta5mods", "Menyoo");
    assert.equal(r.results[0]?.mod.uid, "gta5mods:scripts/menyoo-2-0");
    assert.equal(r.providers[0]?.status, "partial");
    assert.match(r.providers[0]?.note ?? "", /local index not updated/);
  });
});

test("MINERVA is not rewritten to mierda, and a real typo is searched beside the typed words", async () => {
  const asked: string[] = [];
  await withProvider("moddb", async (q) => { asked.push(q.text); return []; }, async () => {
    store().putMods([1, 2, 3, 4].map((i) => mod("moddb", "garrys-mod", "mods/m" + i, "Mierda Pack " + i, { summary: "mierda flashlights" })));
    for (const q of ["MINERVA", "minerva"]) {
      const r = await find("garrys mod", "moddb", q, "search");
      assert.deepEqual(r.corrections, {}, q);
      assert.equal(r.parsed.text, q);
    }
    asked.length = 0;
    const r = await find("garrys mod", "moddb", "flashligt", "search");
    assert.deepEqual(r.corrections, { flashligt: "flashlight" });
    assert.equal(r.parsed.text, "flashligt");
    assert.match(searchText(r, { limit: 5, offset: 0, detail: false, game: "Garry's Mod" }), /Also searched "flashlight" in case "flashligt" is a typo/);
  });
  await withProvider("modrinth", async (q) => { asked.push(q.text); return [mod("modrinth", "minecraft", "a", "Flashligt", { summary: "temperature" })]; }, async () => {
    const r = await find("minecraft", "modrinth", "flashligt", "search");
    assert.deepEqual(r.corrections, {}, "a spelling a listing uses is not a typo");
    assert.ok(asked.includes("flashligt"));
  });
});

test("ArcCW and ARC9 find the framework above its extensions", async () => {
  const rows = [["1", "[ArcCW] Half-Life 2 Weapons Reworked"], ["2", "[ArcCW] Arctic's Customizable Weapons (Base)"], ["3", "[ArcCW] Gunsmith Offensive"], ["4", "ARC9 Blindfire"], ["5", "ARC9 Weapon Base"]]
    .map(([id, name]) => mod("steam", "garrys-mod", id!, name!, { downloads: id === "2" || id === "5" ? 10 : 1e6 }));
  await withProvider("steam", async () => rows, async () => {
    assert.equal((await find("garrys mod", "steam", "ArcCW")).results[0]?.mod.id, "2");
    assert.equal((await find("garrys mod", "steam", "ARC9")).results[0]?.mod.id, "5");
  });
});

test("Sodium Proxy is offered as a close name, never as Sodium, including in auto style", async () => {
  await withProvider("gitlab", async () => [mod("gitlab", "minecraft", "a/sodium-proxy", "Sodium Proxy")], async () => {
    const r = await find("minecraft", "gitlab", "Sodium");
    assert.ok((r.results[0]!.score.factors.relevance ?? 1) < 0.8);
    assert.match(r.notes.join(), /No listing found is called "Sodium"/);
    const server = createServer(), client = new Client({ name: "t", version: "1" }), [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const out = await client.callTool({ name: "search_mods", arguments: { query: "Sodium", game: "Minecraft", providers: ["gitlab"] } });
    assert.match((out.content as { text: string }[])[0]!.text, /No listing found is called "Sodium"[\s\S]*Sodium Proxy/);
    await client.close(); await server.close();
  });
});

test("names with authors, acronyms, subtitles and versions", async () => {
  const sodium = mod("modrinth", "minecraft", "AANobbMI", "Sodium", { author: "jellysquid3" });
  const other = mod("modrinth", "minecraft", "x", "Sodium Blockified", { author: "someone", downloads: 1e9 });
  const asked: string[] = [];
  await withProvider("modrinth", async (q) => { asked.push(q.text); return q.text === "sodium" ? [sodium, other] : [other]; }, async () => {
    const r = await find("minecraft", "modrinth", "Sodium by jellysquid3");
    assert.equal(r.results[0]?.mod.uid, sodium.uid);
    assert.ok(asked.includes("sodium"));
  });
  assert.ok(matchListing(sodium, "Sodium by somebody else").score < 0.95);
  assert.ok(matchListing(mod("moddb", "x", "d", "Death by Daylight"), "Death by Daylight").score === 1);
  for (const [query, name] of [["Menyoo", "Menyoo 2.0"], ["JEI", "Just Enough Items (JEI)"], ["Frostfall", "Frostfall - Hypothermia Camping Survival"]]) assert.ok(matchListing(mod("moddb", "x", "d", name!), query!).score >= 0.95, name);
  assert.ok(matchListing(mod("moddb", "x", "d", "Fabric Energy API"), "Fabric API").score < 0.8);
  await withProvider("modrinth", async () => [], async () => {
    store().putMods([mod("modrinth", "minecraft", "rei", "Roughly Enough Items")]);
    assert.equal((await find("minecraft", "modrinth", "REI")).results[0]?.mod.id, "rei", "letters are looked up in the index");
  });
});

test("one project spelled two ways is one result", () => {
  const a = mod("modrinth", "minecraft", "1", "Just Enough Items (JEI)", { author: "mezz" });
  const b = mod("github", "minecraft", "mezz/jei", "JustEnoughItems", { author: "Mezz" });
  assert.equal(dedupe([a, b]).length, 1);
});

test("a filtered search never adds unfiltered rows from the local index; a name lookup asks for every kind", async () => {
  let kinds: ProviderQuery["kinds"];
  await withProvider("modrinth", async (q) => { kinds = q.kinds; return []; }, async () => {
    PROVIDERS.modrinth.filters = ["tags"];
    store().putMods([mod("modrinth", "minecraft", "old", "Flashlight")]);
    const game = findGame("minecraft")!;
    assert.equal((await searchMods({ game, providers: ["modrinth"], query: "Flashlight", mode: "exact", providerFilters: { tags: ["utility"] } })).results.length, 0);
    assert.ok(kinds?.includes("modpack") && kinds.includes("resource"));
  });
});

test("an empty answer says whether providers were actually searched", async () => {
  for (const [kind, label] of [["rate_limit", "rate limited"], ["auth", "access refused"], ["down", "unreachable"]] as const)
    await withProvider("gitlab", async () => { throw new ProviderError(kind, "HTTP x"); }, async () => {
      const t = searchText(await find("minecraft", "gitlab", "Nothing"), { limit: 5, offset: 0, detail: false, game: "Minecraft" });
      assert.ok(t.includes(`gitlab (${label}: HTTP x)`), t);
      assert.match(t, /does not show the mod is missing/);
    });
});

test("a request naming two subjects keeps listings covering one, labelled, when none covers both", async () => {
  await withProvider("thunderstore", async () => [mod("thunderstore", "bonelab", "a/b", "Torch Pack", { summary: "A flashlight for BONELAB" }), mod("thunderstore", "bonelab", "a/c", "Fusion Lobby", { summary: "Multiplayer tools" })], async () => {
    const r = await find("bonelab", "thunderstore", "dark forest map with a flashlight", "search");
    assert.deepEqual(r.results.map((x) => x.mod.name), ["Torch Pack"]);
    assert.match(r.results[0]!.score.warnings[0]!, /dark forest/);
    assert.match(r.notes.join(), /only some of it/);
  });
});

test("trimming a pack to size keeps the best picks of a thinly served theme", () => {
  const p = (uid: string, category: string, total: number) => ({ category, score: { total }, mod: { uid } });
  const picked = [p("snow", "winter", 63), p("a", "performance", 90), p("b", "performance", 80), p("c", "performance", 70)];
  assert.deepEqual(trimmable(picked, new Set()).map((x) => x.mod.uid), ["c"]);
  assert.deepEqual(trimmable(picked.slice(0, 2), new Set()).map((x) => x.mod.uid), ["snow", "a"]);
});

test("subtitled translations and add-ons do not pass for the mod named before the dash", () => {
  const score = (name: string, query: string): number => matchName({ name, extra: {} }, query).score;
  assert.ok(score("MINERVA - Metastasis", "MINERVA") >= 0.95);
  assert.ok(score("PAC3 - Player Appearance Customizer", "PAC3") >= 0.95);
  assert.ok(score("Alternate Start - Live Another Life (ASLAL) Addon Compendium", "Alternate Start") < 0.8);
  assert.ok(score("USSEP 4.3.3 (RUS)", "USSEP") < 0.8);
  assert.ok(score("Unofficial Skyrim Special Edition Patch - USSEP", "USSEP") >= 0.95);
  const others = ["SKSE Menu Framework", "Address Library for SKSE Plugins", "Security Overhaul SKSE - Regional Locks"];
  assert.ok(filedUnder("SKSE - Safeguard", "SKSE", others));
  assert.ok(!filedUnder("MINERVA - Metastasis", "MINERVA", ["MINERVA Music"]));
  assert.ok(!filedUnder("PAC3 - Player Appearance Customizer", "PAC3", ["PAC3 Extras", "Outfits for PAC3", "PAC3 Editor"]));
  assert.ok(score("Alternate Start - Polish translation", "Alternate Start") < 0.8);
  assert.ok(score("SMIM - Static Mesh Improvement Mod", "SMIM") >= 0.95);
  assert.ok(score("Frostfall - Hypothermia Camping Survival", "Frostfall") >= 0.95);
  assert.ok(score("Address Library for SKSE Plugins", "Address Library") >= 0.95);
  assert.ok(score("Simple Trainer for GTA V", "Simple Trainer") >= 0.95);
  assert.ok(score("SuperBLT 64-bit Beta", "SuperBLT") >= 0.95 && score("SuperBLT-CUS", "SuperBLT") < 0.95);
  assert.ok(score("Script Hook V + Native Trainer", "Script Hook V") >= 0.95);
});

test("a description searched after a short name lookup carries no 'no listing is called' note", async () => {
  await withProvider("gitlab", async () => [mod("gitlab", "minecraft", "a/b", "Horror Pack", { summary: "Scary horror monsters" })], async () => {
    const server = createServer(), client = new Client({ name: "t", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const r = await client.callTool({ name: "search_mods", arguments: { query: "horror mods", game: "Minecraft", providers: ["gitlab"] } });
    assert.doesNotMatch((r.content as { text: string }[])[0]!.text, /No listing found is called/);
    await client.close(); await server.close();
  });
});

test("Build 42 is a game version, not building", () => {
  const p = parseRequest("build 42 survival mods", findGame("project zomboid")!);
  assert.ok(!p.text.includes("build"));
  assert.equal(buildIn("B42 vehicles", findGame("project zomboid")!)?.version, "42");
  assert.equal(buildIn("build 42 houses", findGame("minecraft")!), null);
});

test("each named theme reaches the first results", () => {
  const ranked = [["Snow Trees", "snow winter", 10], ["Snow Huts", "snow", 5], ["Snow Fox", "snow", 1], ["Sodium", "performance fps renderer", 1e8]].map(([name, summary, downloads]) => ({ mod: mod("modrinth", "minecraft", String(name), String(name), { summary: String(summary), downloads: Number(downloads) }), alsoOn: [], score: {} })) as unknown as Ranked[];
  const out = cover(ranked, parseRequest("snowy survival with performance mods", findGame("minecraft")!));
  assert.ok(out.slice(0, 2).some((r) => r.mod.name === "Sodium"));
  assert.equal(out.length, ranked.length);
});

test("a desert title is kept out of a snow pack only", () => {
  assert.ok(offSetting("snowy survival", "Desert Survival House"));
  assert.ok(!offSetting("snowy survival", "Snow and Desert Biomes"));
  assert.ok(!offSetting("desert survival", "Desert Survival House"));
});

test("a name Nexus buries under its add-ons is asked for again by endorsements", async () => {
  await withProvider("nexus", async (q) => [q.providerSort ? mod("nexus", "skyrim", "skyrim/1", "Alternate Start - Live Another Life") : mod("nexus", "skyrim", "skyrim/2", "Skyfall Alternate Start")], async () => {
    const r = await find("skyrim", "nexus", "Alternate Start");
    assert.equal(r.results[0]!.mod.name, "Alternate Start - Live Another Life");
  });
});

test("a title's own short form names it: SKSE64, and -CBBE- set off by dashes", () => {
  const skse = matchListing({ name: "Skyrim Script Extender (SKSE64)", extra: {}, author: null }, "SKSE");
  assert.equal(skse.kind, "acronym");
  assert.ok(skse.score >= 0.95);
  assert.ok(matchName({ name: "Caliente's Beautiful Bodies Enhancer -CBBE-", extra: {} }, "CBBE").score >= 0.95);
  for (const code of ["CHS", "CHT", "JPN", "GER", "ESP"]) assert.ok(matchName({ name: `SkyUI -${code}-`, extra: {} }, "SkyUI").score < 0.95, code);
  assert.ok(matchName({ name: "SSE Engine Fixes (skse64 plugin)", extra: {} }, "SKSE").score < 0.95);
});

test("an exact lookup asks Nexus for the letters inside a title when word search did not name the mod", async () => {
  await withProvider("nexus", async (q) => q.nameContains ? [mod("nexus", "skyrim", "skyrimspecialedition/30379", "Skyrim Script Extender (SKSE64)", { downloads: 15_000_000 })] : [mod("nexus", "skyrim", "skyrimspecialedition/1", "SKSE - Safeguard", { downloads: 1000 })], async () => {
    const r = await find("skyrim", "nexus", "SKSE");
    assert.equal(r.results[0]?.mod.name, "Skyrim Script Extender (SKSE64)");
  });
});

test("a BONELAB map request says mod.io was not searched", async () => {
  const before = PROVIDERS.modio;
  PROVIDERS.modio = { ...before, search: async () => { throw new ProviderError("auth", "needs a key"); } };
  try {
    await withProvider("thunderstore", async () => [], async () => {
      const game = findGame("bonelab")!;
      const r = await searchMods({ game: { ...game, ids: { modio: "bonelab", thunderstore: "bonelab" } }, providers: ["modio", "thunderstore"], query: "horror maps", mode: "niche" });
      assert.ok(r.notes.some((n) => n.includes("mod.io")), JSON.stringify([r.notes, r.providers]));
    });
  } finally { PROVIDERS.modio = before; }
});
