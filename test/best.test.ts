import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { rankListings, type Listing } from "../src/discovery/best.ts";
import { record } from "../src/providers/base.ts";
import type { ProviderId } from "../src/types.ts";

const L = (provider: ProviderId, o: { v?: string; at?: string; downloads?: number; deprecated?: boolean } & Partial<Listing> = {}): Listing => ({
  mod: record({ provider, id: `${provider}-${o.v}-${o.status ?? ""}`, game: "valheim", name: "M", url: "https://x", downloads: o.downloads ?? null, deprecated: o.deprecated ?? false }),
  same: "", status: "likely original", newest: null, fits: null, direct: true, verified: false, deps: false, problem: null,
  version: { id: "x", version: o.v ?? "1.0", publishedAt: o.at ?? "2026-01-01T00:00:00Z", channel: "release", gameVersions: [], loaders: [], dependencies: [], files: [{ filename: "a.zip", url: null, size: 1, hashes: {}, primary: true }], downloads: null, changelog: null }, ...o,
} as Listing);
const best = (l: Listing[]): string => rankListings(l, ["thunderstore"]).order[0]!.mod.uid;

test("the newer version wins, whatever the download counts say", () => {
  const a = L("nexus", { v: "2.1.0", downloads: 10, at: "2026-06-01T00:00:00Z" }), b = L("thunderstore", { v: "2.0.0", downloads: 9e6 });
  assert.equal(best([b, a]), a.mod.uid);
});
test("a higher number on a much older upload is not newer", () => {
  const old = L("nexus", { v: "1.0", at: "2021-06-15T00:00:00Z" }), now = L("thunderstore", { v: "0.16.4", at: "2026-12-24T00:00:00Z" });
  assert.equal(best([old, now]), now.mod.uid);
});
test("copies and deprecated listings lose even with a newer version", () => {
  const good = L("thunderstore", { v: "1.0" });
  assert.equal(best([L("nexus", { v: "3.0", status: "probable copy" }), good]), good.mod.uid);
  assert.equal(best([L("nexus", { v: "3.0", deprecated: true }), good]), good.mod.uid);
});
test("a port that fits beats the original that does not; source code alone never wins", () => {
  const port = L("modrinth", { v: "1.0", fits: true, status: "other uploader" }), orig = L("curseforge", { v: "2.0", fits: false });
  const repo = L("github", { status: "same author" });
  repo.version = null;
  assert.equal(best([orig, repo, port]), port.mod.uid);
});
test("equal listings: checksums, then dependency data, then the game's own mod manager", () => {
  const a = L("thunderstore", { deps: true }), b = L("nexus", { direct: false });
  assert.equal(best([b, a]), a.mod.uid);
  assert.match(rankListings([a, b], []).reason, /dependencies/);
});
