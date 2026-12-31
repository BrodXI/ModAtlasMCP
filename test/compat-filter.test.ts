import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { compatibility, declares, releaseState } from "../src/discovery/compat-state.ts";
import { asksFusionSupport, isFusion } from "../src/discovery/evidence.ts";
import { searchMods, type SearchOptions } from "../src/discovery/search.ts";
import { compareSources, findBetter } from "../src/discovery/best.ts";
import { store } from "../src/db.ts";
import { resolveGame } from "../src/games.ts";
import { PROVIDERS } from "../src/providers/index.ts";
import { record } from "../src/providers/base.ts";
import { modrinth } from "../src/providers/modrinth.ts";
import { resetHosts } from "../src/util/http.ts";
import type { ModRecord, VersionRecord } from "../src/types.ts";

const mc = (id: string, name: string, gameVersions: string[], loaders: string[], extra: Partial<ModRecord> = {}) =>
  record({ provider: "modrinth", id, game: "minecraft", name, summary: `${name} rendering mod`, url: `https://modrinth.com/mod/${id}`, gameVersions, loaders, downloads: 1000, likes: 10, ...extra });
type Fits = (id: string, want: { gameVersion: string; loader: string }) => Promise<boolean | null>;

/** Runs a search against a stand-in Modrinth that filters on the server the way the real one does. */
async function search(rows: ModRecord[], fits: Fits, o: Partial<SearchOptions>) {
  const game = (await resolveGame("minecraft"))!;
  const p = PROVIDERS.modrinth, saved = { search: p.search, fits: p.fits, get: p.get };
  p.search = async (q) => rows.filter((m) => (!q.gameVersion || m.gameVersions.includes(q.gameVersion)) && (!q.loader || m.loaders.includes(q.loader)));
  p.fits = fits;
  p.get = async (id) => rows.find((m) => m.id === id)!;
  try { return await searchMods({ query: "Sodium", game, mode: "exact", providers: ["modrinth"], ...o }); }
  finally { Object.assign(p, saved); }
}

test("a mod that declares neither is left out and said to be, even when the local index still holds it", async () => {
  const sodium = mc("sodium1", "Sodium", ["1.21.1", "26.4"], ["fabric"]);
  store().putMods([sodium]);
  for (const mode of ["exact", "search"] as const) {
    const r = await search([sodium], async () => false, { mode, gameVersion: "1.12.2", loader: "fabric" });
    assert.ok(!r.results.some((x) => x.mod.uid === sodium.uid), mode);
    assert.equal(r.excluded, 1, mode);
    assert.match(r.notes.join("\n"), /Left out 1 match\(es\) incompatible with 1\.12\.2 fabric, including Sodium \(modrinth:sodium1\)/);
    assert.ok(!r.notes.some((n) => n.startsWith("No listing found is called")), mode);
  }
});

test("a mod the server filter hides is still reported as incompatible, not as missing", async () => {
  const sodium = mc("sodium2", "Sodium Two", ["26.4"], ["fabric"]);
  const r = await search([sodium], async () => false, { query: "Sodium Two", gameVersion: "1.12.2", loader: "fabric" });
  assert.match(r.notes.join("\n"), /incompatible with 1\.12\.2 fabric, including Sodium Two/);
});

test("version and loader must come from one release", async () => {
  const both = mc("joint1", "Joint", ["1.20.1", "1.21.1"], ["fabric", "neoforge"]);
  const want = { query: "Joint", gameVersion: "1.21.1", loader: "fabric" };
  const yes = await search([both], async () => true, want);
  assert.equal(yes.results[0]!.score.compatibility, "compatible");
  assert.equal(yes.results[0]!.score.total, 100);
  assert.ok(yes.results[0]!.score.warnings.every((w) => !w.includes("confirmed")));
  const no = await search([both], async () => false, want);
  assert.equal(no.results.length, 0);
  assert.equal(no.excluded, 1);
  const failed = await search([both], async () => { throw new Error("down"); }, want);
  assert.equal(failed.results[0]!.score.compatibility, "unknown");
  assert.equal(failed.results[0]!.score.total, 95);
  assert.equal(failed.incomplete, true);
  assert.match(failed.notes.join("\n"), /release check\(s\) failed/);
});

test("a version read out of the wording ranks but never excludes", async () => {
  const old = mc("words1", "Wordy", ["1.20.1"], ["fabric"]);
  store().putMods([old]);
  const r = await search([old], async () => true, { query: "wordy rendering 1.12.2", mode: "search" });
  assert.equal(r.excluded, undefined);
  assert.ok(r.results.every((x) => x.score.compatibility !== "compatible"));
});

test("unknown is its own state", () => {
  const want = { gameVersion: "1.21.1", loader: "fabric" };
  assert.equal(compatibility(mc("a", "A", [], []), want).state, "unknown");
  assert.equal(compatibility(mc("b", "B", ["1.20.1"], []), want).state, "incompatible");
  // Titles and partial file lists can show support, never rule it out.
  assert.equal(compatibility(mc("c", "C", ["1.20.1"], ["forge"], { extra: { discoveryCoverage: "partial" } }), want).state, "unknown");
  // Datapacks run under any loader, and resource packs need none.
  assert.equal(compatibility(mc("d", "D", ["1.21.1"], ["forge"], { tags: ["datapack"] }), want).state, "unknown");
  assert.equal(compatibility(mc("e", "E", ["1.21.1"], [], { kind: "resource" }), want).state, "compatible");
  assert.equal(compatibility(mc("f", "F", ["1.21.1"], ["fabric"]), { gameVersion: "1.21.1", loader: "quilt" }).state, "unknown");
  assert.equal(releaseState({ gameVersions: ["1.21.1"], loaders: ["fabric"] } as unknown as VersionRecord, { gameVersion: "1.21.1", loader: "quilt" }), null);
  assert.equal(declares(["41.78"], "41"), true);
  assert.equal(declares(["1.21"], "1"), false);
  assert.equal(declares(["1.21.1"], "1.21"), false);
});

test("Modrinth is asked for releases that have both at once", async () => {
  const real = globalThis.fetch, asked: string[] = [];
  let loaders: string[] = [];
  resetHosts();
  globalThis.fetch = (async (u: string | URL) => { asked.push(decodeURIComponent(String(u))); return new Response(JSON.stringify(loaders.length ? [{ loaders }] : []), { headers: { "content-type": "application/json" } }); }) as typeof fetch;
  try {
    assert.equal(await modrinth.fits!("p1", { gameVersion: "1.12.2", loader: "fabric" }, {}), false);
    assert.match(asked[0]!, /project\/p1\/version\?include_changelog=false&game_versions=\["1\.12\.2"\]&loaders=\["fabric","datapack"\]/);
    loaders = ["fabric"];
    assert.equal(await modrinth.fits!("p2", { gameVersion: "1.21.1", loader: "fabric" }, {}), true);
    assert.equal(await modrinth.fits!("p3", { gameVersion: "1.21.1", loader: "quilt" }, {}), null);
  } finally { globalThis.fetch = real; resetHosts(); }
});

test("compare says there is no release when version and loader never meet", async () => {
  const m = mc("cmp1", "Comparable", ["1.20.1", "1.21.1"], ["fabric", "neoforge"]);
  const v = (gv: string, loader: string): VersionRecord => ({ id: gv, version: gv, publishedAt: null, channel: "release", gameVersions: [gv], loaders: [loader], dependencies: [], files: [], downloads: null, changelog: null });
  const game = (await resolveGame("minecraft"))!;
  const p = PROVIDERS.modrinth, saved = { search: p.search, versions: p.versions, get: p.get, fits: p.fits };
  p.search = async () => [];
  p.versions = async () => [v("1.21.1", "neoforge"), v("1.20.1", "fabric")];
  p.get = async () => m;
  p.fits = async () => false;
  try {
    const t = { game, gameVersion: "1.21.1", loader: "fabric" };
    const s = await compareSources(m, t);
    assert.equal(s.best!.fits, false);
    const better = await findBetter(m, { ...t, unfit: true });
    assert.equal(better.blocked, "without a release for Minecraft 1.21.1 fabric");
  } finally { Object.assign(p, saved); }
});

test("Fusion owes no evidence about itself, but things asked to work with it do", async () => {
  const bonelab = (name: string, summary: string) => record({ provider: "thunderstore", id: `bonelab/${name}`, game: "bonelab", name, summary, url: "https://thunderstore.io/x" });
  assert.ok(isFusion(bonelab("Fusion", "")) && isFusion(bonelab("BONELAB_Fusion", "")) && isFusion(bonelab("LabFusion", "")));
  assert.ok(!isFusion(bonelab("Fusion_Protector", "")) && !isFusion(bonelab("Cold Fusion", "")));
  for (const q of ["Fusion", "BONELAB Fusion", "fusion mod", "Fusion by Lakatrazz"]) assert.equal(asksFusionSupport(q), false, q);
  for (const q of ["fusion compatible maps", "fusion mods", "weapons that work with fusion"]) assert.equal(asksFusionSupport(q), true, q);
  const game = (await resolveGame("bonelab"))!;
  const p = PROVIDERS.gamebanana, saved = { search: p.search, get: p.get };
  p.search = async () => [bonelab("Fusion", "A multiplayer mod."), bonelab("Arena Map", "A fusion arena map.")].map((m) => ({ ...m, provider: "gamebanana" as const, uid: `gamebanana:${m.name}` }));
  p.get = async () => { throw new Error("unused"); };
  try {
    const warned = async (query: string, mode: "exact" | "search") => (await searchMods({ query, game, mode, providers: ["gamebanana"] })).results.filter((r) => r.score.warnings.some((w) => /Fusion/.test(w))).map((r) => r.mod.name);
    assert.deepEqual(await warned("Fusion", "exact"), []);
    assert.deepEqual(await warned("fusion compatible maps", "search"), ["Arena Map"]);
  } finally { Object.assign(p, saved); }
});
