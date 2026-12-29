/**
 * Live search-engine benchmark over MCP, against real provider services and an empty data folder.
 * Usage: node scripts/bench/engine-live.ts [--root <checkout>] [--out <file.json>]
 * `--root` measures another checkout (for example a worktree of the baseline commit) with the same questions.
 * Providers run side by side, questions to one provider run one after another. No credentials are used.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const arg = (n: string): string | null => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] ?? null : null; };
const root = resolve(arg("--root") ?? new URL("../../", import.meta.url).pathname);
process.env.MODATLAS_HOME = mkdtempSync(join(tmpdir(), "atlas-live-"));
for (const k of Object.keys(process.env)) if (/^(MODIO|CURSEFORGE|STEAM|NEXUS|GITHUB|GITLAB|MODRINTH)_/i.test(k)) delete process.env[k];
const from = (p: string): Promise<any> => import(pathToFileURL(join(root, p)).href);
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { createServer } = await from("src/server.ts");
/** [game, provider, query, acceptable first ids; an empty list means the right answer is "no such mod here"] */
const Q: [string, string, string, string[]][] = [
  ["Minecraft", "modrinth", "Sodium", ["AANobbMI"]], ["Minecraft", "modrinth", "Sodum", ["AANobbMI"]], ["Minecraft", "modrinth", "Lithium", ["gvQqBUqZ"]], ["Minecraft", "modrinth", "Iris", ["YL57xq9U"]],
  ["Minecraft", "modrinth", "Fabric API", ["P7dR8mSH"]], ["Minecraft", "modrinth", "FerriteCore", ["uXXizFIs"]], ["Minecraft", "modrinth", "JEI", ["u6dRKJwZ"]], ["Minecraft", "modrinth", "REI", ["nfn13YXA"]], ["Minecraft", "modrinth", "Sodium by jellysquid3", ["AANobbMI"]],
  ["Garry's Mod", "steam", "ArcCW", ["2131057232"]], ["Garry's Mod", "steam", "ARC9", ["2910505837"]], ["Garry's Mod", "steam", "Wiremod", ["160250458"]], ["Garry's Mod", "steam", "PAC3", ["104691717"]], ["Garry's Mod", "steam", "ULX", ["557962280"]],
  ["Minecraft", "gitlab", "Sodium", []], ["Minecraft", "github", "Sodium", ["CaffeineMC/sodium"]],
  ["Lethal Company", "thunderstore", "MoreCompany", ["lethal-company/notnotnotswipez-MoreCompany"]], ["Lethal Company", "thunderstore", "Mimics", ["lethal-company/x753-Mimics"]], ["Lethal Company", "thunderstore", "BepInExPack", ["lethal-company/BepInEx-BepInExPack"]], ["Lethal Company", "thunderstore", "MoreCompny", ["lethal-company/notnotnotswipez-MoreCompany"]],
  ["GTA V", "gta5mods", "Menyoo", ["scripts/menyoo-2-0"]], ["Garry's Mod", "moddb", "MINERVA", []],
];
const server = createServer(), c = new Client({ name: "engine-live", version: "1" });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(b), c.connect(a)]);
interface Row { provider: string; query: string; tier: "cold" | "warm"; ms: number; bytes: number; rank: number | null; ok: boolean; top: string; text: string }
const rows: Row[] = [];
const groups = Map.groupBy(Q, (q) => q[1]);
await Promise.all([...groups.values()].map(async (qs) => {
  for (const tier of ["cold", "warm"] as const) for (const [game, provider, query, want] of qs) {
    const t = performance.now();
    const r = await c.callTool({ name: "search_mods", arguments: { query, game, providers: [provider], limit: 5 } }, undefined, { timeout: 120_000 });
    const text = (r.content as { text: string }[])[0]!.text;
    const hits = [...text.matchAll(/^\d+\. \*\*(.*?)\*\* `([^`]+)` by (.*?) ·/gm)];
    const i = hits.findIndex((h) => want.some((w) => h[2] === `${provider}:${w}`));
    const same = hits.some((h) => h[1]!.toLowerCase() === query.toLowerCase());
    rows.push({ provider, query, tier, ms: Math.round(performance.now() - t), bytes: Buffer.byteLength(text), rank: i < 0 ? null : i + 1, ok: want.length ? i === 0 : !hits.length || same || text.includes("No listing found is called"), top: hits.slice(0, 2).map((h) => `${h[1]} [${h[2]}] by ${h[3]}`).join(" | "), text });
  }
}));
const q = (xs: number[], p: number): number => [...xs].sort((x, y) => x - y)[Math.ceil(xs.length * p) - 1] ?? 0;
const sum = (tier: Row["tier"]): object => { const l = rows.filter((r) => r.tier === tier); return { tier, questions: l.length, firstCorrect: l.filter((r) => r.ok).length, p50ms: q(l.map((r) => r.ms), 0.5), p95ms: q(l.map((r) => r.ms), 0.95), p50bytes: q(l.map((r) => r.bytes), 0.5), totalBytes: l.reduce((n, r) => n + r.bytes, 0) }; };
const out = { at: new Date().toISOString(), node: process.version, summary: [sum("cold"), sum("warm")], rows: rows.map(({ text: _t, ...r }) => r) };
if (arg("--out")) writeFileSync(arg("--out")!, JSON.stringify(out, null, 1) + "\n");
if (process.argv.includes("--text")) for (const r of rows.filter((x) => x.tier === "cold")) console.log(`\n### ${r.provider} ${r.query}\n${r.text}`);
for (const r of rows.filter((x) => x.tier === "cold")) console.log(`${r.ok ? "ok  " : "MISS"} ${r.provider} "${r.query}" rank ${r.rank} ${r.ms}ms ${r.bytes}B → ${r.top}`);
console.log(JSON.stringify(out.summary));
await c.close(); await server.close();
process.exit(0);
