/**
 * The core live test: find the mod, look for something better, compare the same mod across providers, give one answer.
 * Usage: node scripts/live/chain.ts [case number ...]     Writes docs/results/chain.md. All requests are real.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { searchMods } from "../../src/discovery/search.ts";
import { bestOption } from "../../src/discovery/best.ts";
import { resolveGame } from "../../src/games.ts";
import { mapPool } from "../../src/util/pool.ts";
import { bestText } from "../../src/format.ts";
/** `find` is how a player would type it; `is` is what must come back. */
const CASES: { game: string; find: string; is: RegExp; version?: string; loader?: string }[] = [
  { game: "lethal company", find: "skinwalkrs", is: /^skinwalkers$/i },
  { game: "lethal company", find: "mimics", is: /^mimics$/i },
  { game: "bonelab", find: "marrow gore", is: /marrowgore/i },
  { game: "minecraft", find: "frostful", is: /^frostiful$/i, version: "1.21.1", loader: "fabric" },
  { game: "minecraft", find: "farmers delight", is: /farmer'?s delight/i, version: "1.21.1", loader: "fabric" },
  { game: "valheim", find: "epic loot", is: /epic ?loot/i },
  { game: "valheim", find: "seasons", is: /^seasons$/i },
  { game: "skyrim", find: "frostfall", is: /frostfall/i },
  { game: "project zomboid", find: "britas weapon pack", is: /brita/i, version: "42" },
  { game: "payday 2", find: "superblt", is: /blt/i },
  { game: "gta v", find: "lively world", is: /lively world/i },
  { game: "repo", find: "more upgrades", is: /more ?upgrades/i },
];
const only = process.argv.slice(2).map(Number);
// Three at a time: ten at once would measure our own politeness limits instead of the chain.
const out = await mapPool(CASES, 3, async (c, i) => {
  if (only.length && !only.includes(i + 1)) return null;
  const t0 = performance.now();
  try {
    const game = (await resolveGame(c.game))!;
    const f = await searchMods({ query: c.find, game, mode: "exact", deadlineMs: 10_000 });
    const t1 = performance.now(), hit = f.results[0]?.mod;
    if (!hit) return { c, ok: false, text: "nothing found", ms: [t1 - t0, 0] };
    const o = { game, gameVersion: c.version ?? null, loader: c.loader ?? null };
    const { better: b, sources: s } = await bestOption(hit, o);
    return { c, ok: c.is.test(hit.name), text: bestText(hit, b, s, c.version ? [game.name, c.version, c.loader].filter(Boolean).join(" ") : null), ms: [t1 - t0, performance.now() - t1], found: hit.uid, listings: s.listings.length, best: s.best?.mod.uid, better: b.blocked ? (b.successors[0]?.name ?? b.better[0]?.r.mod.name) : b.better[0]?.r.mod.name };
  } catch (e) { return { c, ok: false, text: `error: ${(e as Error).message}`, ms: [performance.now() - t0, 0] }; }
});
const done = out.filter((x) => x !== null);
const md = [`# Find, compare, choose: live results\n\nRun ${new Date().toISOString().slice(0, 16)}Z with \`scripts/live/chain.ts\` against the real sites. "Found" checks the first result against the expected mod. Whether an alternative really is better remains a judgment; the evidence is printed so it can be checked.\n`, "| typed | game | found | listings | best source | better alternative | find | compare |\n|---|---|---|---|---|---|---|---|", ...done.map((r) => `| ${r.c.find} | ${r.c.game}${r.c.version ? ` ${r.c.version}` : ""} | ${r.ok ? "PASS" : "FAIL"} ${"found" in r ? `\`${r.found}\`` : r.text} | ${"listings" in r ? r.listings : 0} | ${"best" in r ? `\`${r.best}\`` : "-"} | ${("better" in r && r.better) || "none"} | ${Math.round(r.ms[0]!)} ms | ${Math.round(r.ms[1]!)} ms |`), ...done.map((r) => `\n## ${r.c.find} (${r.c.game})\n\n${r.text}`)].join("\n");
if (!only.length) { const d = new URL("../../docs/results/", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "chain.md"), md + "\n"); }
console.log(md);
process.exit(0);
