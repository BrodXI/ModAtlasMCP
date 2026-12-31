import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRequest } from "../src/discovery/concepts.ts";
import { poolIdf, scoreMod, type RankContext } from "../src/discovery/rank.ts";
import { record } from "../src/providers/base.ts";

const mod = (name: string, summary: string, tags: string[] = []) =>
  record({ provider: "nexus", id: "x/" + name, game: "g", name, summary, url: "https://example.test/" + encodeURIComponent(name), tags });
function rank(query: string, pool: ReturnType<typeof mod>[]) {
  const parsed = parseRequest(query, null);
  const c: RankContext = { parsed, game: null, gameVersion: null, loader: null, novelty: 0.5, weights: {}, idf: poolIdf(pool, parsed) };
  return new Map(pool.map((m) => [m.name, scoreMod(m, c)]));
}

test('"fps boost" is one request about performance, not also about anything called boost', () => {
  for (const q of ["fps boost", "boost fps", "improve performance", "reduce lag"])
    assert.deepEqual(parseRequest(q, null).groups.map((g) => g.name), ["performance"], q);
  const got = rank("fps boost", [
    mod("Boosted Gear - High School DxD", "The Boosted Gear. Boost, lock it in and spend it on dashes."),
    mod("Boosted health", "More health for the player."),
    mod("Simple Performance Tweaks", "Preset tweaks for improved performance."),
  ]);
  assert.ok(got.get("Boosted Gear - High School DxD")!.factors.relevance! < 0.18);
  assert.ok(got.get("Boosted health")!.factors.relevance! < 0.18);
  assert.ok(got.get("Simple Performance Tweaks")!.factors.relevance! > 0.5);
});

test("a boost that is not about performance keeps its own word", () => {
  assert.ok(parseRequest("health boost", null).groups.some((g) => g.name === "boost"));
});

test("a boost owned by another word stays, and a caller concept does not bring back the loose one", () => {
  assert.ok(parseRequest("jump boost lag", null).groups.some((g) => g.name === "boost"));
  assert.ok(!parseRequest("x", null, ["fps boost"]).groups[0]!.terms.some((t) => t.t === "boost"));
});

test("a map that says it runs well does not outrank a performance mod", () => {
  const got = rank("performance", [
    mod("Water Arena", "A new map that is very performance friendly.", ["Maps"]),
    mod("Frame Saver", "Improves performance in large fights.", ["Miscellaneous"]),
  ]);
  assert.ok(got.get("Frame Saver")!.total > got.get("Water Arena")!.total);
  const fixes = rank("lag", [mod("Minimap Lag Fix", "Less lag.", ["Map"]), mod("MoreFPS", "Less lag.", ["Maps"])]);
  for (const s of fixes.values()) assert.ok(!s.warnings.some((w) => w.startsWith("a map")));
});

test("a listing that only says faster or boost is not an answer to fps boost", () => {
  const got = rank("fps boost", [
    record({ provider: "modio", id: "1/1", game: "g", name: "BoostedZiplineWheel", summary: "A faster zipline wheel.", body: "Go faster.", url: "https://mod.io/g/g/m/z" }),
    mod("Foveated Rendering", "Foveated rendering for any GPU.", ["Performance Optimization"]),
  ]);
  assert.ok(got.get("BoostedZiplineWheel")!.factors.relevance! < 0.18);
  assert.ok(got.get("Foveated Rendering")!.factors.relevance! >= 0.18);
});
