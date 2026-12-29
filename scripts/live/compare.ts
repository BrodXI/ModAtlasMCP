/**
 * Same questions, two code trees. Runs live searches against the source tree given as the first argument, so an old
 * commit checked out elsewhere can be measured with this exact driver.
 *   node scripts/live/compare.ts <repo root> <out.json> [provider ...]
 * Cold = empty data folder; warm = the same question again in the same process. Every number comes from real sites.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
process.env.MODATLAS_HOME = mkdtempSync(join(tmpdir(), "mod-atlas-compare-"));
const [root = ".", out = "compare.json", ...only] = process.argv.slice(2);
const load = (p: string) => import(pathToFileURL(resolve(root, p)).href);
const real = globalThis.fetch;
const net = { requests: 0, bytes: 0 };
globalThis.fetch = (async (u: string, o?: RequestInit) => {
  net.requests++;
  const r = await real(u, o);
  if (!r.body) return r;
  const count = new TransformStream<Uint8Array, Uint8Array>({ transform(c, k) { net.bytes += c.length; k.enqueue(c); } });
  return new Response(r.body.pipeThrough(count), { status: r.status, statusText: r.statusText, headers: r.headers });
}) as typeof fetch;
const { searchMods } = await load("src/discovery/search.ts");
const { findGame, resolveGame } = await load("src/games.ts");
/** first = must be ranked first; top = must appear in the first five. */
export const CASES: { provider: string; game: string; q: string; mode: "exact" | "niche"; first?: RegExp; top?: RegExp; gameVersion?: string; loader?: string; kinds?: string[] }[] = [
  ...["Sodium", "Lithium", "Iris", "Fabric API", "FerriteCore"].map((q) => ({ provider: "modrinth", game: "minecraft", q, mode: "exact" as const, first: new RegExp(`^${q.replace(" ", " ?")}`, "i"), gameVersion: "1.21.1", loader: "fabric" })),
  { provider: "modrinth", game: "minecraft", q: "snowy survival with temperature", mode: "niche", top: /cold|frost|snow|ice|temperature|winter|scorch/i, gameVersion: "1.21.1", loader: "fabric" },
  { provider: "modrinth", game: "minecraft", q: "Complementary Shaders Reimagined", mode: "exact", first: /complementary/i, kinds: ["resource"] },
  { provider: "modrinth", game: "minecraft", q: "Fabulously Optimized", mode: "exact", first: /^fabulously optimized$/i, kinds: ["modpack"] },
  { provider: "nexus", game: "skyrim", q: "SkyUI", mode: "exact", first: /^skyui$/i },
  { provider: "nexus", game: "skyrim", q: "Address Library", mode: "exact", first: /^address library( for skse plugins)?$/i },
  { provider: "nexus", game: "fallout 4", q: "Place Everywhere", mode: "exact", first: /^place everywhere$/i },
  { provider: "nexus", game: "blade & sorcery", q: "Medieval MegaPack", mode: "exact", first: /medieval mega ?pack/i },
  { provider: "nexus", game: "skyrim", q: "camping and hypothermia survival", mode: "niche", top: /frostfall|campfire|sunhelm|frostbite|cold|surviv/i },
  { provider: "gamebanana", game: "team fortress 2", q: "scattergun", mode: "exact", first: /scattergun/i },
  { provider: "modworkshop", game: "payday 2", q: "SuperBLT", mode: "exact", first: /^superblt( 64-bit beta)?$/i },
  { provider: "modworkshop", game: "payday 2", q: "BeardLib", mode: "exact", first: /^beardlib$/i },
  { provider: "moddb", game: "fallout 4", q: "MINERVA", mode: "exact" },
  { provider: "gta5mods", game: "gta v", q: "Menyoo", mode: "exact", first: /menyoo/i },
  { provider: "gta5mods", game: "gta v", q: "Script Hook V", mode: "exact", first: /^script hook v( \+ native trainer)?$/i },
  { provider: "gitlab", game: "minecraft", q: "Cobblemon", mode: "exact", first: /^cobblemon$/i },
  { provider: "gitlab", game: "minecraft", q: "Sodium", mode: "exact" },
];
/** Added after the first fixes, reported apart from the original questions. "Alternate Start" and "SKSE" come from the verification findings. */
export const HELD_OUT: typeof CASES = [
  { provider: "modrinth", game: "minecraft", q: "Cloth Config API", mode: "exact", first: /^cloth config( api)?$/i },
  { provider: "modrinth", game: "minecraft", q: "Mod Menu", mode: "exact", first: /^mod menu$/i },
  { provider: "modrinth", game: "minecraft", q: "quests and better fps", mode: "niche", top: /^(sodium|embeddium|lithium|ferritecore)$/i, gameVersion: "1.21.1", loader: "fabric" },
  { provider: "modrinth", game: "minecraft", q: "frozen wasteland with optimisation", mode: "niche", top: /^(sodium|lithium|ferritecore|modernfix)$/i, gameVersion: "1.21.1", loader: "fabric" },
  { provider: "nexus", game: "skyrim", q: "Unofficial Skyrim Special Edition Patch", mode: "exact", first: /^unofficial skyrim special edition patch( - usse?ep)?$/i },
  { provider: "nexus", game: "skyrim", q: "Alternate Start", mode: "exact", first: /^alternate start( - live another life( - sse)?)?( - alternate start)?$/i },
  { provider: "nexus", game: "skyrim", q: "SKSE", mode: "exact", first: /^(skyrim )?script extender.*$|^skse(64)?$/i },
  { provider: "steam", game: "garrys mod", q: "VJ Base", mode: "exact", first: /^vj base$/i },
  { provider: "thunderstore", game: "lethal company", q: "LethalLib", mode: "exact", first: /^lethallib$/i },
];
const rows = [];
for (const c of [...CASES, ...HELD_OUT.map((x) => ({ ...x, heldOut: true }))].filter((x) => !only.length || only.includes(x.provider))) {
  const game = findGame(c.game) ?? (await resolveGame(c.game));
  const run = async () => {
    const before = { ...net }, t = performance.now();
    try {
      const r = await searchMods({ query: c.q, game, mode: c.mode, providers: [c.provider], deadlineMs: 15_000, ...(c.gameVersion ? { gameVersion: c.gameVersion } : {}), ...(c.loader ? { loader: c.loader } : {}), ...(c.kinds ? { kinds: c.kinds } : {}) });
      const names: string[] = r.results.slice(0, 5).map((x: { mod: { name: string } }) => x.mod.name);
      return { ms: Math.round(performance.now() - t), requests: net.requests - before.requests, bytes: net.bytes - before.bytes, names, status: r.providers[0]?.status, note: r.providers[0]?.note, corrections: r.corrections };
    } catch (e) { return { ms: Math.round(performance.now() - t), requests: net.requests - before.requests, bytes: net.bytes - before.bytes, names: [] as string[], status: "threw", note: (e as Error).message }; }
  };
  const cold = await run(), warm = await run();
  const ok = c.first ? c.first.test(cold.names[0] ?? "") : c.top ? cold.names.some((n) => c.top!.test(n)) : null;
  rows.push({ heldOut: "heldOut" in c, provider: c.provider, query: c.q, mode: c.mode, ok, cold, warm, rssMiB: Math.round(process.memoryUsage().rss / 1048576) });
  console.log(`${ok === null ? "INFO" : ok ? "ok  " : "MISS"} ${c.provider.padEnd(12)} ${c.q.padEnd(34)} ${String(cold.ms).padStart(6)} / ${String(warm.ms).padStart(5)} ms  ${String(cold.requests).padStart(3)} req ${Math.round(cold.bytes / 1024)} KB  ${cold.names.slice(0, 3).join(" | ") || `(${cold.status}: ${cold.note ?? "no results"})`}`);
}
const pct = (v: number[], p: number) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] ?? 0; };
const judged = rows.filter((r) => r.ok !== null);
const hits = (held: boolean) => `${judged.filter((r) => r.heldOut === held && r.ok).length}/${judged.filter((r) => r.heldOut === held).length}`;
const summary = { hits: hits(false), heldOut: hits(true), coldP50: pct(rows.map((r) => r.cold.ms), 0.5), coldP95: pct(rows.map((r) => r.cold.ms), 0.95), warmP50: pct(rows.map((r) => r.warm.ms), 0.5), warmP95: pct(rows.map((r) => r.warm.ms), 0.95), requests: rows.reduce((n, r) => n + r.cold.requests, 0), warmRequests: rows.reduce((n, r) => n + r.warm.requests, 0), bytes: rows.reduce((n, r) => n + r.cold.bytes, 0), peakRssMiB: Math.max(...rows.map((r) => r.rssMiB)) };
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), summary, rows }, null, 1));
console.log(JSON.stringify(summary));
process.exit(0);
