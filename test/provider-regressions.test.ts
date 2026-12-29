import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareSources } from "../src/discovery/best.ts";
import { declares } from "../src/discovery/rank.ts";
import { dedupe, loaderInText } from "../src/discovery/search.ts";
import { findGame } from "../src/games.ts";
import { record } from "../src/providers/base.ts";
import { gh } from "../src/providers/github.ts";
import { PROVIDERS } from "../src/providers/index.ts";
import { ProviderError, type ModRecord } from "../src/types.ts";
import { getText, rawFetch, resetHosts } from "../src/util/http.ts";

test("public pages stay cached despite cookies, private or no-cache", async (t) => {
  resetHosts();
  let hits = 0, headers: Record<string, string> = {};
  t.mock.method(globalThis, "fetch", async () => { hits++; return new Response("page", { headers }); });
  const cases: Record<string, string>[] = [{ "set-cookie": "a=1" }, { "cache-control": "max-age=0, private, must-revalidate" }, { "cache-control": "no-cache, private" }];
  for (const [i, h] of cases.entries()) {
    headers = h; hits = 0;
    for (let n = 0; n < 2; n++) await getText(`https://cache${i}.invalid/page`);
    assert.equal(hits, 1, JSON.stringify(h));
  }
});

test("credentials follow a same-origin redirect, never another origin, a loop or a sign-in exchange", async (t) => {
  resetHosts();
  const seen: string[] = [];
  let to = "/repositories/1";
  t.mock.method(globalThis, "fetch", async (u: unknown) => {
    seen.push(String(u));
    return String(u).endsWith("/repositories/1") ? new Response("moved") : new Response(null, { status: 301, headers: { location: to } });
  });
  const o = { headers: { authorization: "Bearer fixture" }, ttl: 0, retries: 0 };
  assert.equal((await getText("https://api.github.com/repos/o/old", o)).text, "moved");
  for (const bad of ["https://other.invalid/repositories/1", "http://api.github.com/repositories/1"]) {
    seen.length = 0; to = bad;
    await assert.rejects(getText("https://api.github.com/repos/o/old", o), /refused redirect/);
    assert.equal(seen.length, 1);
  }
  seen.length = 0; to = "/repos/o/old";
  await assert.rejects(getText("https://api.github.com/repos/o/old", o), /refused redirect/);
  assert.equal(seen.length, 4);
  seen.length = 0; to = "/repositories/1";
  await assert.rejects(rawFetch("https://api.github.com/repos/o/old", { ...o, private: true }), /refused redirect/);
  assert.equal(seen.length, 1);
});

test("an exhausted GitHub quota is a rate limit, and the provider's text is not echoed", async (t) => {
  resetHosts();
  t.mock.method(globalThis, "fetch", async () => new Response('{"message":"API rate limit exceeded for 1.2.3.4"}', { status: 403 }));
  await assert.rejects(gh("/repos/a/b", 0, {}), (e) => e instanceof ProviderError && e.kind === "rate_limit" && /token/.test(e.message) && !e.message.includes("1.2.3.4"));
});

test("mod.io per-game and per-user hosts are paced like api.mod.io", async (t) => {
  for (const h of ["api.mod.io", "g-5.modapi.io", "u-7.modapi.io"]) {
    resetHosts();
    let hits = 0;
    const m = t.mock.method(globalThis, "fetch", async () => { hits++; return new Response("{}"); });
    const stop = new AbortController();
    const all = Promise.allSettled(Array.from({ length: 30 }, (_, i) => rawFetch(`https://${h}/v1/${i}`, { signal: stop.signal })));
    await new Promise((r) => setTimeout(r, 300));
    stop.abort(); await all; m.mock.restore();
    assert.equal(hits, 20, h);
  }
});

test("a bare major build covers its minor versions", () => {
  assert.ok(declares(["42"], "42.13"));
  assert.ok(declares(["Build 42"], "42.13"));
  assert.ok(!declares(["41"], "42.13"));
  assert.ok(!declares(["42.12"], "42.13"));
  assert.ok(!declares(["1"], "1.21.1"));
});

const listing = (provider: ModRecord["provider"], id: string, x: Partial<ModRecord> = {}): ModRecord =>
  record({ provider, id, name: "Mimics", game: "skyrim", author: "Bob", url: `https://x.invalid/${id}`, summary: "Monsters that copy voices", body: "x", ...x });

test("one author's mod on two sites is one result unless the repositories differ", () => {
  const a = "https://github.com/bob/a", b = "https://github.com/bob/b";
  const n = (...m: ModRecord[]): number => dedupe(m).length;
  assert.equal(n(listing("nexus", "1"), listing("gamebanana", "2")), 1);
  assert.equal(n(listing("nexus", "1", { sourceUrl: a }), listing("gamebanana", "2")), 1);
  assert.equal(n(listing("nexus", "1", { sourceUrl: a }), listing("gamebanana", "2", { sourceUrl: b })), 2);
  assert.equal(n(listing("nexus", "1", { sourceUrl: a }), listing("gamebanana", "2", { sourceUrl: b }), listing("moddb", "3")), 3);
  assert.equal(n(listing("nexus", "1", { sourceUrl: a }), listing("gamebanana", "2", { sourceUrl: a }), listing("moddb", "3", { sourceUrl: b })), 2);
  assert.equal(n(listing("nexus", "1"), listing("gamebanana", "2", { author: "Eve" })), 2);
  assert.equal(n(listing("nexus", "1"), listing("nexus", "2")), 2);
});

test("source comparison finds the same author's listing on another site", async () => {
  const game = findGame("skyrim")!, before = { ...PROVIDERS };
  const rows: Partial<Record<string, ModRecord>> = { nexus: listing("nexus", "skyrimspecialedition/2", { game: game.key }), gamebanana: listing("gamebanana", "Mod/9", { game: game.key }) };
  try {
    for (const p of Object.values(before)) PROVIDERS[p.id] = { ...p, search: async () => (rows[p.id] ? [{ ...rows[p.id]! }] : []), get: async () => ({ ...rows[p.id]! }), versions: async () => [] };
    const r = await compareSources({ ...rows.nexus! }, { game });
    assert.deepEqual(r.listings.map((l) => l.mod.provider).sort(), ["gamebanana", "nexus"]);
  } finally { Object.assign(PROVIDERS, before); }
});

test("loader words count only when they mean the loader", () => {
  for (const q of ["medieval blacksmith forge and anvil", "fabric dyes and quilt blocks", "a forge for smelting", "abandoned villages"]) assert.equal(loaderInText(q), null, q);
  for (const [q, want] of [["Minecraft Fabric 1.21.1 survival", "fabric"], ["1.20.1 forge temperature", "forge"], ["temperature mods for Forge", "forge"], ["quilt mods with weather", "quilt"], ["neoforge horror", "neoforge"]] as const) assert.equal(loaderInText(q), want, q);
});
