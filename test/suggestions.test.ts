import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareSources, findBetter } from "../src/discovery/best.ts";
import { dedupe, searchMods, successors } from "../src/discovery/search.ts";
import { parseRequest } from "../src/discovery/concepts.ts";
import { matchFocus, searchFocus } from "../src/discovery/evidence.ts";
import { store } from "../src/db.ts";
import { findGame, resolveGame } from "../src/games.ts";
import { PROVIDERS } from "../src/providers/index.ts";
import { record } from "../src/providers/base.ts";
import { resetHosts } from "../src/util/http.ts";
import type { ModRecord, ProviderId } from "../src/types.ts";

const REPO = "https://github.com/CaffeineMC/sodium";
const ENGINE = "A high-performance rendering engine replacement for Minecraft, which greatly improves frame rates and reduces micro-stutter.";
const mc = (provider: ProviderId, id: string, name: string, x: Partial<ModRecord> = {}): ModRecord =>
  record({ provider, id, name, game: "minecraft", url: `https://x.invalid/${id}`, summary: ENGINE, body: "x", ...x });
/** What the three sites answered for Sodium on 2026-12-31: one repository, three spellings of who made it. */
const sodium = (): ModRecord[] => [
  mc("modrinth", "AANobbMI", "Sodium", { author: "jellysquid3", sourceUrl: REPO, downloads: 272_000_000 }),
  mc("curseforge", "394468", "Sodium", { author: "JellySquid", sourceUrl: REPO, downloads: 175_000_000 }),
  mc("github", "CaffeineMC/sodium", "sodium", { author: "CaffeineMC", sourceUrl: REPO }),
];

// Runs first: what other tests leave in the local index would join the candidates and shift their weights.
async function replacements(mod: ModRecord, rivals: ModRecord[], gameVersion: string) {
  const game = (await resolveGame("minecraft"))!, before = { ...PROVIDERS };
  try {
    for (const p of Object.values(before)) PROVIDERS[p.id] = { ...p, search: async () => (p.id === "modrinth" ? rivals.map((r) => ({ ...r })) : []), get: async () => ({ ...mod }), versions: async () => [], fits: async () => null };
    const b = await findBetter(mod, { game, gameVersion });
    return [...b.better.map((x) => x.r.mod.name), ...b.close.map((x) => x.mod.name)];
  } finally { Object.assign(PROVIDERS, before); }
}

test("sharing only the goal does not make a mod a replacement", async () => {
  const at = { gameVersions: ["1.12.2"], loaders: ["fabric"] };
  const mod = mc("modrinth", "s", "Lithic", { gameVersions: ["1.21.1"], loaders: ["fabric"] });
  const idle = mc("modrinth", "d", "Dozer", { ...at, summary: "Dynamically lowers frame rate and volume to improve performance while running in the background." });
  const renderer = mc("modrinth", "r", "Quicksilver", { ...at, summary: "A rendering rewrite that improves performance and frame rates." });
  const got = await replacements(mod, [idle, renderer], "1.12.2");
  // The local index may offer others; what matters is which of these two passes.
  assert.ok(got.includes("Quicksilver") && !got.includes("Dozer"), got.join());
});

test("listings that name one repository under one title are one project", () => {
  const [one, ...rest] = dedupe(sodium());
  assert.equal(rest.length, 0);
  assert.equal(one!.mod.uid, "modrinth:AANobbMI");
  assert.deepEqual(one!.alsoOn.sort(), ["curseforge:394468", "github:CaffeineMC/sodium"]);
});

test("a shared repository does not join other titles, several uploads on one site, or a pack of many mods", () => {
  const [mr, cf, gh] = sodium();
  assert.equal(dedupe([mr!, { ...cf!, name: "Sodium Reforged" }]).length, 2);
  assert.equal(dedupe([mr!, cf!, gh!, { ...cf!, uid: "curseforge:1", id: "1", author: "somebody" }]).length, 4);
  const pack = "https://github.com/someone/all-my-mods";
  assert.equal(dedupe([{ ...mr!, sourceUrl: pack }, { ...cf!, sourceUrl: pack }]).length, 2);
});

test("comparing sources finds the other sites' listings and says why they were matched", async () => {
  const game = (await resolveGame("minecraft"))!, before = { ...PROVIDERS };
  const [mr, cf, gh] = sodium();
  const rows: Partial<Record<ProviderId, ModRecord>> = { modrinth: mr!, curseforge: cf!, github: gh! };
  try {
    // Modrinth's project page names no author; only its search does.
    for (const p of Object.values(before)) PROVIDERS[p.id] = { ...p, search: async () => (rows[p.id] ? [{ ...rows[p.id]! }] : []), get: async () => ({ ...rows[p.id]!, ...(p.id === "modrinth" ? { author: null } : {}) }), versions: async () => [], fits: async () => null };
    const s = await compareSources({ ...mr!, author: null }, { game });
    assert.deepEqual(s.listings.map((l) => l.mod.provider).sort(), ["curseforge", "github", "modrinth"]);
    assert.equal(s.namesakes.length, 0);
    const by = new Map(s.listings.map((l) => [l.mod.provider, l]));
    assert.equal(by.get("modrinth")!.mod.author, "jellysquid3");
    assert.equal(by.get("github")!.status, "linked source");
    assert.match(by.get("github")!.same, /same title and source repository/);
  } finally { Object.assign(PROVIDERS, before); }
});

test("translations and add-ons are not continuations of a mod", () => {
  const old = mc("modrinth", "old", "Sodium", { updatedAt: "2025-01-01T00:00:00Z" });
  const newer = { updatedAt: "2026-01-01T00:00:00Z" };
  store().putMods([
    mc("modrinth", "tr", "Translations for Sodium", { ...newer, summary: "Updated translations." }),
    mc("modrinth", "ex", "Extras for Sodium", { ...newer, summary: "An updated set of options." }),
    mc("modrinth", "fk", "Sodium Continued", { ...newer, summary: "A maintained fork." }),
  ]);
  assert.deepEqual(successors(old).map((m) => m.uid), ["modrinth:fk"]);
});

test("asked for weapons, a mention of a gun or of aiming is not a weapon", () => {
  const b = (name: string, summary: string, tags: string[] = []): ModRecord => record({ provider: "thunderstore", id: name, game: "bonelab", name, summary, tags, url: "https://x.invalid" });
  const [f] = searchFocus("Fusion-compatible weapons");
  assert.equal(f!.label, "weapons");
  assert.equal(matchFocus(b("Huntsman", "Spider go yeet. Fusion compatible."), f!), 0);
  assert.equal(matchFocus(b("BetterFlatPlayer", "Play on a monitor: aim down sights, weapon wheel, holsters and Fusion support.", ["Code Mods"]), f!), 0);
  assert.equal(matchFocus(b("Gun_SFX", "Adds Gun SFX into the game.", ["Audio"]), f!), 0);
  assert.equal(matchFocus(b("BuildGun", "Respawn prop builds with the Spawn Gun.", ["Utility"]), f!), 0.4);
  assert.equal(matchFocus(b("Rick_Portal_Gun", "Three portal guns. Walk through them.", ["Custom Weapons"]), f!), 0.4);
  assert.equal(matchFocus(b("MP5K", "An MP5K.", ["Custom Weapons"]), f!), 1);
  assert.equal(matchFocus(b("Godzilla", "Adds three new rifles and a sword."), f!), 1);
  assert.equal(matchFocus(b("TaCZ", "A gun mod with animations."), f!), 1);
  assert.equal(matchFocus(b("Sheath", "Keeps your sword visible on your back."), f!), 0.4);
  for (const q of ["weapon sounds", "horror maps without weapons", "realistic weapon handling"]) assert.ok(!searchFocus(q).some((x) => x.label === "weapons"), q);
});

test("\"Fusion-compatible\" says how, not what", () => {
  const names = parseRequest("Fusion-compatible weapons", findGame("bonelab")!).groups.map((g) => g.name);
  assert.ok(!names.includes("compatible"), names.join());
  assert.ok(parseRequest("compatibility patch", null).groups.some((g) => g.name === "compatibility"));
});

test("a first search joins the projects although Modrinth's search names no repository, and source code does not outlive a ruled-out project", async () => {
  const game = (await resolveGame("minecraft"))!, before = { ...PROVIDERS }, real = globalThis.fetch;
  const [mr, cf, gh] = sodium().map((m) => ({ ...m, name: m.provider === "github" ? "freshmod" : "Freshmod", sourceUrl: "https://github.com/x/freshmod", gameVersions: m.provider === "github" ? [] : ["1.21.1"], loaders: m.provider === "github" ? [] : ["fabric"] }));
  const rows: Partial<Record<ProviderId, ModRecord>> = { modrinth: { ...mr!, sourceUrl: null }, curseforge: cf!, github: gh! };
  resetHosts();
  globalThis.fetch = (async () => new Response(JSON.stringify([{ id: "AANobbMI", slug: "freshmod", title: "Freshmod", description: "", body: "", categories: [], additional_categories: [], loaders: ["fabric"], game_versions: ["1.21.1"], downloads: 1, followers: 1, source_url: "https://github.com/x/freshmod", versions: [], project_type: "mod" }]), { headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    for (const p of Object.values(before)) PROVIDERS[p.id] = { ...p, search: async () => (rows[p.id] ? [{ ...rows[p.id]! }] : []), get: async () => ({ ...rows[p.id]! }), fits: async () => null };
    const run = (x: object) => searchMods({ query: "Freshmod", game, mode: "exact", providers: ["modrinth", "curseforge", "github"], ...x });
    const first = await run({});
    assert.equal(first.results.length, 1, first.results.map((r) => r.mod.uid).join());
    assert.equal(first.results[0]!.alsoOn.length, 2);
    const old = await run({ gameVersion: "1.12.2", loader: "fabric" });
    assert.equal(old.results.length, 0, old.results.map((r) => r.mod.uid).join());
    assert.match(old.notes.join("\n"), /incompatible with 1\.12\.2 fabric/);
  } finally { Object.assign(PROVIDERS, before); globalThis.fetch = real; resetHosts(); }
});

test("guns are not swords", () => {
  const m = (name: string, summary: string): ModRecord => mc("modrinth", name, name, { summary, body: null });
  const [f] = searchFocus("gun mods");
  assert.equal(f!.label, "guns");
  assert.equal(matchFocus(m("Medieval Weaponry", "Adds swords and spears."), f!), 0);
  assert.equal(matchFocus(m("Zero", "A complete remaster of the gun mod."), f!), 1);
});

test("a portal gun, an armed character and a sling are not the weapons asked for", () => {
  const b = (name: string, summary: string, tags: string[] = []): ModRecord => mc("modrinth", name, name, { summary, tags, body: null });
  const [guns] = searchFocus("gun mods"), [weapons] = searchFocus("Fusion-compatible weapons");
  assert.ok(matchFocus(b("Portal Gun", "This mod adds the Portal Gun to Minecraft!", ["Armor, Tools, and Weapons"]), guns!) < 0.6);
  assert.ok(matchFocus(b("Gun Ford", "An armed NPC.", ["NPC"]), weapons!) <= 0.4);
  assert.equal(matchFocus(b("WeaponSling", "Adds a sling to weapons.", ["Custom Weapons"]), weapons!), 0.6);
  assert.equal(matchFocus(b("Zero", "A remaster of the gun mod."), guns!), 1);
});

test("the left-out line names the project asked for first, with every listing of it", async () => {
  const game = (await resolveGame("minecraft"))!, before = { ...PROVIDERS };
  const at = { gameVersions: ["1.21.1"], loaders: ["fabric"], sourceUrl: "https://github.com/x/leftmod" };
  const addon = (n: string): ModRecord => mc("modrinth", n, `Leftmod ${n}`, { author: n, gameVersions: ["1.21.1"], loaders: ["fabric"], downloads: 9e9 });
  const rows: Partial<Record<ProviderId, ModRecord[]>> = { modrinth: [mc("modrinth", "lm", "Leftmod", { ...at, author: "a" }), addon("Extra"), addon("Plus"), addon("Lite")], curseforge: [mc("curseforge", "1", "Leftmod", { ...at, author: "b" })] };
  try {
    for (const p of Object.values(before)) PROVIDERS[p.id] = { ...p, search: async () => (rows[p.id] ?? []).map((r) => ({ ...r })), fits: async () => null };
    const r = await searchMods({ query: "Leftmod", game, mode: "exact", providers: ["modrinth", "curseforge"], gameVersion: "1.12.2", loader: "fabric" });
    assert.match(r.notes.join("\n"), /including Leftmod \((?:modrinth:lm, curseforge:1|curseforge:1, modrinth:lm)\)/);
  } finally { Object.assign(PROVIDERS, before); }
});

test("one team's two pages are one project although the titles and first-listed members differ", async () => {
  const said = "The most Immersive and Customizable modern FPS experience in Minecraft - A complete Remaster of the TaC gun mod by the original team.";
  const page = (provider: ProviderId, id: string, name: string, author: string, x: Partial<ModRecord> = {}): ModRecord =>
    mc(provider, id, name, { author, summary: said, extra: { slug: "timeless-and-classics-zero" }, ...x });
  const mr = page("modrinth", "SzzJttH8", "[TaCZ] Timeless and Classics Zero", "craneblock6666", { downloads: 34_000_000 });
  const cf = page("curseforge", "1028108", "[TaCZ] Timeless and Classics Zero Guns", "nekocrane");
  const [one, ...rest] = dedupe([mr, cf]);
  assert.equal(rest.length, 0);
  assert.deepEqual([one!.mod.uid, ...one!.alsoOn], ["modrinth:SzzJttH8", "curseforge:1028108"]);
  assert.equal(dedupe([mr, { ...cf, extra: { slug: "tacz-copy" } }]).length, 2);
  assert.equal(dedupe([mr, { ...cf, summary: said + " Reworked." }]).length, 2);
  assert.equal(dedupe([{ ...mr, sourceUrl: "https://github.com/a/tacz" }, { ...cf, sourceUrl: "https://github.com/b/tacz" }]).length, 2);
  assert.equal(dedupe([{ ...mr, summary: "Adds guns." }, { ...cf, summary: "Adds guns." }]).length, 2);
  assert.equal(dedupe([mr, cf, { ...cf, uid: "curseforge:2", id: "2", author: "x" }]).length, 3);

  const game = (await resolveGame("minecraft"))!, before = { ...PROVIDERS };
  const rows: Partial<Record<ProviderId, ModRecord>> = { modrinth: mr, curseforge: cf };
  try {
    for (const p of Object.values(before)) PROVIDERS[p.id] = { ...p, search: async () => (rows[p.id] ? [{ ...rows[p.id]! }] : []), get: async () => ({ ...rows[p.id]! }), versions: async () => [], fits: async () => null };
    const s = await compareSources(mr, { game });
    assert.deepEqual(s.listings.map((l) => l.mod.provider).sort(), ["curseforge", "modrinth"]);
    assert.ok(s.listings.every((l) => l.status === "unverified origin"));
  } finally { Object.assign(PROVIDERS, before); }
});
