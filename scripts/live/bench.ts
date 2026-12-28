/** Measures Mod Atlas over MCP, the way a client uses it. Usage: npm run bench   (writes docs/results/benchmarks.md) */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, cpus } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const home = mkdtempSync(join(tmpdir(), "mod-atlas-bench-"));
const root = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");
const c = new Client({ name: "bench", version: "1" });
const tr = new StdioClientTransport({ command: process.execPath, args: [join(root, "dist/mod-atlas.mjs")], env: { ...(process.env as Record<string, string>), MODATLAS_HOME: home } });
const t0 = performance.now();
await c.connect(tr);
await c.listTools();
const start = performance.now() - t0;
const pid = tr.pid!;
const mem = (k: string): number | null => { try { return Math.round(Number(new RegExp(`${k}:\\s+(\\d+)`).exec(readFileSync(`/proc/${pid}/status`, "utf8"))![1]) / 1024); } catch { return null; } };
const cpu = (): number => { try { const f = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" "); return (Number(f[11]) + Number(f[12])) * 10; } catch { return NaN; } };
const idleStart = mem("VmRSS");
const rows: [string, string, number[], string][] = [];
const call = async (name: string, args: object): Promise<number> => { const t = performance.now(); const r = await c.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { timeout: 280_000 }); if (r.isError) throw new Error((r.content as { text: string }[])[0]!.text); return performance.now() - t; };
const measure = async (label: string, target: string, n: number, name: string, args: (i: number) => object, note = ""): Promise<void> => { const ts: number[] = []; try { for (let i = 0; i < n; i++) ts.push(await call(name, args(i))); } catch (e) { note = `failed: ${(e as Error).message.slice(0, 120)}`; } rows.push([label, target, ts, note]); console.log(label, ts.map((x) => Math.round(x)).join(" "), note); };
const G = { game: "lethal company" };
const Q = ["shadow figures", "haunted interiors", "darker facility", "stalking monster", "walkie talkie static", "fog weather", "new moons", "player corpses", "breathing sounds", "locked doors"];
const M = ["temperature", "blizzard", "campfire cooking", "ruins", "wolves"];
await measure("First full Lethal Company catalogue sync", "none set", 1, "manage_providers", () => ({ action: "sync", ...G, wait_seconds: 200 }), "about 53,000 packages");
const afterSync = mem("VmHWM");
await measure("Second sync, nothing or little changed", "none set", 2, "manage_providers", () => ({ action: "sync", ...G, wait_seconds: 200 }));
await measure("Search in the local index", "< 250 ms", 10, "search_mods", (i) => ({ query: Q[i], ...G, style: "search", providers: ["thunderstore"] }));
await measure("Same search repeated (cached)", "< 100 ms", 10, "search_mods", (i) => ({ query: Q[i], ...G, style: "search", providers: ["thunderstore"] }));
await measure("Live search, all Minecraft providers", "2-5 s", 5, "search_mods", (i) => ({ query: M[i], game: "minecraft", game_version: "1.21.1", style: "search" }));
await measure("Niche recommendations, live", "5-15 s", 3, "search_mods", (i) => ([{ query: "being separated from teammates is genuinely terrifying", ...G, style: "niche" }, { query: "harsh winter where cold kills", game: "minecraft", game_version: "1.21.1", style: "niche" }, { query: "npc soldiers that react realistically to being shot", game: "bonelab", style: "niche" }])[i]!);
const all = ["readme", "changelog", "versions", "dependencies", "issues", "source", "alternatives", "web"];
await measure("Deep research, every section", "15-45 s", 3, "research_mod", (i) => ({ mod: ["thunderstore:lethal-company/Rudeman-Isolation", "modrinth:Ae6qoBj3", "thunderstore:bonelab/TheForge-MarrowGore"][i], sections: all }), "GitHub issue lookups were blocked in the test session, so real runs add about 1 s");
await measure("100-mod Minecraft pack, archives checked", "1-3 min", 1, "build_modpack", () => ({ name: "bench", game: "minecraft", game_version: "1.21.1", loader: "fabric", size: 100, experience: "winter survival: temperature, food, snow accumulation, exploration, immersion", wait_seconds: 280 }), "cold file cache");
const peak = mem("VmHWM");
await new Promise((r) => setTimeout(r, 3000));
const c1 = cpu();
await new Promise((r) => setTimeout(r, 20_000));
const idleCpu = (cpu() - c1) / 20_000 * 100, idleEnd = mem("VmRSS");
await c.close();
const med = (a: number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const f = (x: number): string => (x < 1000 ? `${Math.round(x)} ms` : `${(x / 1000).toFixed(1)} s`);
const md = `# Benchmarks

Measured ${new Date().toISOString().slice(0, 16)}Z by \`npm run bench\`, over the real MCP stdio connection, starting from an empty data folder. Machine: ${cpus().length} cores (${cpus()[0]!.model}), Linux container behind a proxy, Node ${process.version}. A home connection will differ, mostly on the live rows. Windows timings were not measured.

| operation | target | runs | median | worst | note |
|---|---|---|---|---|---|
| Server start until tools are listed | none set | 1 | ${f(start)} | ${f(start)} | |
${rows.map(([l, t, ts, n]) => `| ${l} | ${t} | ${ts.length} | ${ts.length ? f(med(ts)) : "-"} | ${ts.length ? f(Math.max(...ts)) : "-"} | ${n} |`).join("\n")}

| resource | value |
|---|---|
| Memory right after start | ${idleStart} MB |
| Peak memory during the first catalogue sync | ${afterSync} MB |
| Peak memory over the whole run | ${peak} MB |
| Memory when idle afterwards | ${idleEnd} MB |
| CPU while idle (20 s sample) | ${idleCpu.toFixed(2)} % of one core |
`;
mkdirSync(join(root, "docs/results"), { recursive: true });
writeFileSync(join(root, "docs/results/benchmarks.md"), md);
console.log(md);
process.exit(0);
