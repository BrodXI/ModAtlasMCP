import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRequest } from "../src/discovery/concepts.ts";
import { liveQueries } from "../src/discovery/search.ts";
import { findGame } from "../src/games.ts";

const queries = (query: string, concepts: string[] = []): string[] => liveQueries(parseRequest(query, findGame("Minecraft"), concepts), "search");

test("a long description asks sites for word pairs, not only single words", () => {
  const q = queries("talk to friends nearby with my microphone");
  assert.ok(q.includes("nearby microphone"), q.join(" | "));
});

test("the caller's concepts are not glued together into pairs", () => {
  const q = queries("something for my base", ["mimicry", "doppelganger"]);
  assert.ok(!q.includes("mimicry doppelganger"), q.join(" | "));
});
