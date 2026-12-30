import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { searchMods } from "../src/discovery/search.ts";
import { resolveGame } from "../src/games.ts";
import { PROVIDERS } from "../src/providers/index.ts";
import { record } from "../src/providers/base.ts";
import { ProviderError } from "../src/types.ts";

test("a search whose page reads failed says so, so it is not kept for the full cache time", async () => {
  const p = PROVIDERS.gamebanana, search = p.search, get = p.get;
  const game = (await resolveGame("valheim"))!;
  const hit = record({ provider: "gamebanana", id: "1", game: game.key, name: "Flashlight", summary: "A flashlight.", url: "https://gamebanana.com/mods/1" });
  p.search = async () => [hit];
  try {
    for (const [kind, incomplete] of [["timeout", true], ["not_found", undefined]] as const) {
      p.get = async () => { throw new ProviderError(kind, "no page"); };
      const r = await searchMods({ query: "flashlight", game, mode: "niche", providers: ["gamebanana"], enrich: 20 });
      assert.equal(r.incomplete, incomplete, kind);
      assert.equal(r.results.length, 1);
    }
  } finally { p.search = search; p.get = get; }
});
