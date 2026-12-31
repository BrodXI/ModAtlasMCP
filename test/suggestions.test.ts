import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareSources, findBetter } from "../src/discovery/best.ts";
import { dedupe, successors } from "../src/discovery/search.ts";
import { parseRequest } from "../src/discovery/concepts.ts";
import { matchFocus, searchFocus } from "../src/discovery/evidence.ts";
import { store } from "../src/db.ts";
import { findGame, resolveGame } from "../src/games.ts";
import { PROVIDERS } from "../src/providers/index.ts";
import { record } from "../src/providers/base.ts";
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
  assert.equal(matchFocus(b("BuildGun", "Respawn prop builds with the Spawn Gun.", ["Utility"]), f!), 0.6);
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
