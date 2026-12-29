import { home } from "./setup.ts";
import { test, beforeEach, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import { Store, store, useStore } from "../src/db.ts";
import { findGame } from "../src/games.ts";
import { PROVIDERS } from "../src/providers/index.ts";
import { jsonArrayItems, removedPackages, syncState } from "../src/providers/thunderstore-catalogue.ts";
import { inspectThunderstore, resolveDependencies } from "../src/providers/thunderstore-inspect.ts";
import { importPack } from "../src/pack/import.ts";
import { resetHosts } from "../src/util/http.ts";

const ts = PROVIDERS.thunderstore, game = findGame("lethal company")!, C = "lethal-company";
const pkg = (full: string, versions: [string, string[]?][], o: Record<string, unknown> = {}) => {
  const [owner, name] = [full.slice(0, full.indexOf("-")), full.slice(full.indexOf("-") + 1)];
  return { name, full_name: full, owner, date_created: "2025-01-01T00:00:00Z", date_updated: "2025-06-01T00:00:00Z", rating_score: 1, is_deprecated: false, has_nsfw_content: false, categories: ["Mods"], ...o,
    versions: versions.map(([v, deps]) => ({ name, full_name: `${full}-${v}`, description: `${name} "quoted \\" downloads": 999 versions`, dependencies: deps ?? [], download_url: `https://thunderstore.io/package/download/${owner}/${name}/${v}/`, downloads: 100, date_created: "2025-01-01T00:00:00Z", website_url: "", version_number: v, file_size: 1, is_active: true })) };
};
type Pkg = ReturnType<typeof pkg>;
/** A fake site: the index lists one content-addressed chunk per group of packages. */
function site(t: TestContext) {
  const blobs = new Map<string, Buffer>(), log: string[] = [];
  let urls: string[] = [];
  const fail = new Map<string, "http" | "cut" | "corrupt">();
  const publish = (...groups: Pkg[][]): string[] => (urls = groups.map((g) => {
    const b = gzipSync(JSON.stringify(g)), url = `https://ccdn.thunderstore.io/live/blob-storage/sha256/${createHash("sha256").update(b).digest("hex")}.blob`;
    blobs.set(url, b);
    return url;
  }));
  t.mock.method(globalThis, "fetch", async (u: unknown) => {
    const url = String(u);
    log.push(url);
    if (url.includes("package-listing-index")) return new Response(gzipSync(JSON.stringify(urls)));
    const b = blobs.get(url);
    if (!b) return new Response("no", { status: 404 });
    if (fail.get(url) === "http") return new Response("no", { status: 404 });
    if (fail.get(url) === "corrupt") return new Response(Buffer.concat([b, Buffer.from("x")]));
    return new Response(b);
  });
  return { publish, fail, chunkRequests: () => log.filter((u) => u.includes("/sha256/")), clear: () => log.splice(0) };
}
let n = 0;
beforeEach(() => { resetHosts(); useStore(new Store(join(home, `ts-${n++}.db`))); });
const sync = () => ts.sync!(game, { force: true });
const names = () => (store().db.prepare("SELECT uid FROM mods ORDER BY uid").all() as { uid: string }[]).map((r) => r.uid.split("/")[1]);

const base = [pkg("BepInEx-BepInExPack", [["5.4.2100"], ["5.4.1902"]]), pkg("A-Core", [["2.0.0", ["BepInEx-BepInExPack-5.4.2100"]], ["1.0.0", ["BepInEx-BepInExPack-5.4.1902"]]])];
const more = [pkg("notnotnotswipez-MoreCompany", [["1.11.0", ["BepInEx-BepInExPack-5.4.2100", "A-Core-1.0.0"]]])];

test("only chunks with new hashes are downloaded", async (t) => {
  const s = site(t);
  s.publish(base, more);
  assert.deepEqual(await sync(), { added: 3, total: 3, skipped: false });
  s.clear();
  assert.equal((await sync()).skipped, true);
  assert.equal(s.chunkRequests().length, 0);
  const changed = [pkg("notnotnotswipez-MoreCompany", [["1.12.0"], ["1.11.0"]], { date_updated: "2025-07-01T00:00:00Z" })];
  s.publish(base, changed);
  assert.equal((await sync()).added, 1);
  assert.equal(s.chunkRequests().length, 1);
  assert.deepEqual(syncState(C)!.last!.chunks, { total: 2, downloaded: 1, reused: 1 });
  assert.equal(store().getMod(`thunderstore:${C}/notnotnotswipez-MoreCompany`)!.latestVersion, "1.12.0");
  assert.deepEqual(readdirSync(join(home, "thunderstore-chunks")), []);
});

test("the complete version history is kept", async (t) => {
  site(t).publish([pkg("A-Old", Array.from({ length: 40 }, (_, i) => [`1.0.${39 - i}`] as [string]))]);
  await sync();
  assert.equal((await ts.versions(`${C}/A-Old`, {})).length, 40);
});

test("an interrupted update changes nothing and resumes from the verified parts", async (t) => {
  const s = site(t);
  s.publish(base, more);
  await sync();
  const [a, b] = s.publish([pkg("A-New", [["1.0.0"]])], [pkg("B-New", [["1.0.0"]])]) as [string, string];
  s.fail.set(b, "http");
  await assert.rejects(sync());
  assert.deepEqual(names(), ["A-Core", "BepInEx-BepInExPack", "notnotnotswipez-MoreCompany"]);
  assert.equal(syncState(C)!.total, 3);
  s.fail.clear(); s.clear(); resetHosts();
  await sync();
  assert.deepEqual(s.chunkRequests(), [b], `${a} is already on disk`);
  assert.deepEqual(names(), ["A-New", "B-New"]);
});

test("a damaged download is never applied", async (t) => {
  const s = site(t);
  const [a] = s.publish(base) as [string];
  s.fail.set(a, "corrupt");
  await assert.rejects(sync(), /published hash/);
  assert.deepEqual(names(), []);
  assert.equal(syncState(C), null);
  assert.equal(s.chunkRequests().length, 3);
});

test("cancelling keeps the old catalogue", async (t) => {
  const s = site(t);
  s.publish(base);
  await sync();
  s.publish(more);
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(ts.sync!(game, { force: true, signal: stop.signal }));
  assert.deepEqual(names(), ["A-Core", "BepInEx-BepInExPack"]);
});

test("removed and deprecated packages are reported", async (t) => {
  const s = site(t);
  s.publish(base, more);
  await sync();
  s.publish([base[0]!, { ...base[1]!, is_deprecated: true }]);
  await sync();
  assert.deepEqual(syncState(C)!.last!.removed, ["notnotnotswipez-MoreCompany"]);
  assert.deepEqual(syncState(C)!.last!.deprecated, ["A-Core"]);
  assert.ok(removedPackages(C)["notnotnotswipez-MoreCompany"]);
  assert.equal(store().getVersions(`thunderstore:${C}/notnotnotswipez-MoreCompany`), null);
  await assert.rejects(ts.versions(`${C}/notnotnotswipez-MoreCompany`, {}), /removed from Thunderstore/);
  s.publish(base, more);
  await sync();
  assert.deepEqual(removedPackages(C), {});
});

test("an index built by the previous format gets its history filled in", async (t) => {
  const s = site(t);
  s.publish(base);
  await sync();
  const { v: _v, last: _l, ...old } = syncState(C)!;
  store().setKv(`ts-sync:${C}`, old);
  store().putVersions(`thunderstore:${C}/A-Core`, []);
  await new Promise((r) => setTimeout(r, 5));
  s.clear();
  await sync();
  assert.equal(s.chunkRequests().length, 1);
  assert.equal(store().getVersions(`thunderstore:${C}/A-Core`)!.length, 2);
});

test("dependency trees are exact or latest, list shared packages once and never substitute a version", async (t) => {
  site(t).publish(base, more, [pkg("Me-Pack", [["1.0.0", ["notnotnotswipez-MoreCompany-1.11.0", "A-Core-2.0.0", "Gone-Mod-1.0.0", "A-Core-9.9.9"]]], { categories: ["Modpacks"] })]);
  await sync();
  const exact = resolveDependencies(game, ["Me-Pack"]);
  assert.equal(exact.mode, "exact");
  assert.deepEqual(exact.packages.map((p) => `${p.name} ${p.version}`), ["BepInEx-BepInExPack 5.4.2100", "A-Core 2.0.0", "notnotnotswipez-MoreCompany 1.11.0", "Me-Pack 1.0.0"]);
  assert.equal(exact.packages[0]!.neededBy, 2);
  assert.ok(exact.missing.some((m) => m.startsWith("Gone-Mod")) && exact.missing.some((m) => m.startsWith("A-Core-9.9.9")));
  assert.ok(exact.conflicts.some((c) => c.startsWith("A-Core")));
  const latest = resolveDependencies(game, ["notnotnotswipez-MoreCompany"]);
  assert.equal(latest.mode, "latest");
  assert.equal(latest.packages.find((p) => p.name === "A-Core")!.version, "2.0.0");
  const old = resolveDependencies(game, ["A-Core-1.0.0"], "exact");
  assert.deepEqual(old.packages.map((p) => p.version), ["5.4.1902", "1.0.0"]);
  await assert.rejects(inspectThunderstore("manifest", { locator: `${C}/Me-Pack` }, {}), /unresolved/);
  const m = await inspectThunderstore("manifest", { locator: `${C}/A-Core`, query: "My pack!" }, {}) as { name: string; dependencies: string[] };
  assert.deepEqual([m.name, m.dependencies], ["My_pack_", ["BepInEx-BepInExPack-5.4.2100", "A-Core-2.0.0"]]);
});

test("a mod manager profile imports with its exact versions", async (t) => {
  site(t).publish(base, more);
  await sync();
  const ver = (s: string) => { const [major, minor, patch] = s.split(".").map(Number); return { major, minor, patch }; };
  const r2x = JSON.stringify({ profileName: "Friday", community: C, mods: [{ name: "A-Core", version: ver("1.0.0"), enabled: true }, { name: "Gone-Mod", version: ver("1.0.0"), enabled: true }, { name: "notnotnotswipez-MoreCompany", version: ver("1.11.0"), enabled: false }] });
  const file = join(home, "friday.r2z");
  writeFileSync(file, zipSync({ "export.r2x": strToU8(r2x) }));
  const p = await importPack(file);
  assert.deepEqual(p.entries.map((e) => [e.uid, e.version.version]), [[`thunderstore:${C}/A-Core`, "1.0.0"]]);
  assert.ok(p.findings.some((f) => f.type === "missing-dependency") && p.external[0]!.name === "Gone-Mod-1.0.0");
});

test("the array splitter survives any read boundary and rejects cut-off input", async () => {
  const items = [{ a: 'x\\"}{[', b: [1, { c: "é\\\\" }] }, { d: "]" }];
  const raw = Buffer.from(JSON.stringify(items));
  for (let size = 1; size <= 7; size++) {
    const out: unknown[] = [];
    for await (const s of jsonArrayItems((async function* () { for (let i = 0; i < raw.length; i += size) yield raw.subarray(i, i + size); })())) out.push(JSON.parse(s));
    assert.deepEqual(out, items);
  }
  await assert.rejects(async () => { for await (const _ of jsonArrayItems((async function* () { yield raw.subarray(0, raw.length - 1); })())); }, /truncated/);
});
