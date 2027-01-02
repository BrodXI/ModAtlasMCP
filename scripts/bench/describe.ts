/**
 * Judged top-five relevance for description searches, over MCP against the live services.
 * Usage: node scripts/bench/describe.ts [--cache <dir>] [--out <file.json>] [--held-out | --all] [--concepts]
 * Grades live in describe-grades.json: 2 = what was asked for, 1 = partly or only related, 0 = no.
 * `--concepts` also sends each case's search ideas, as a calling AI would.
 * `--cache` replays earlier HTTP answers, so two versions of the code are compared on the same data.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const arg = (n: string): string | null => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] ?? null : null; };
process.env.MODATLAS_HOME = mkdtempSync(join(tmpdir(), "atlas-describe-"));
for (const k of Object.keys(process.env)) if (/^(MODIO|CURSEFORGE|STEAM|NEXUS|GITHUB|GITLAB|MODRINTH)_/i.test(k)) delete process.env[k];
const cache = arg("--cache");
if (cache) {
  mkdirSync(cache, { recursive: true });
  const live = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const file = join(cache, createHash("sha256").update(`${init?.method ?? "GET"} ${String(input)} ${String(init?.body ?? "")}`).digest("hex"));
    if (existsSync(file)) {
      const c = JSON.parse(readFileSync(file, "utf8")) as { status: number; headers: [string, string][]; body: string };
      return new Response(Buffer.from(c.body, "base64"), { status: c.status, headers: c.headers });
    }
    const r = await live(input, init);
    if (r.status !== 200) return r;
    const body = Buffer.from(await r.arrayBuffer());
    const headers = [...r.headers].filter(([k]) => !/^(content-encoding|content-length|set-cookie)$/i.test(k));
    writeFileSync(file, JSON.stringify({ status: 200, headers, body: body.toString("base64") }));
    return new Response(body, { status: 200, headers });
  };
}
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { createServer } = await import("../../src/server.ts");
const cases = JSON.parse(readFileSync(new URL("describe-cases.json", import.meta.url), "utf8")) as { id: string; game: string; query: string; heldOut?: boolean; concepts: string[] }[];
const gradesFile = new URL("describe-grades.json", import.meta.url);
const grades = (existsSync(gradesFile) ? JSON.parse(readFileSync(gradesFile, "utf8")) : {}) as Record<string, Record<string, number>>;
const PROVIDERS = ["modrinth", "thunderstore", "nexus", "steam", "gamebanana", "modworkshop", "moddb", "gta5mods", "curseforge", "modio"];
const server = createServer(), c = new Client({ name: "describe-bench", version: "1" });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(b), c.connect(a)]);
const rows: { id: string; heldOut: boolean; score: number; first: number; anyGood: boolean; unjudged: number; ms: number; bytes: number; top: string[]; text: string }[] = [];
for (const k of cases.filter((x) => process.argv.includes("--all") || !!x.heldOut === process.argv.includes("--held-out"))) {
  const t = performance.now();
  const r = await c.callTool({ name: "search_mods", arguments: { query: k.query, game: k.game, providers: PROVIDERS, limit: 5, ...(process.argv.includes("--concepts") ? { concepts: k.concepts } : {}) } }, undefined, { timeout: 180_000 });
  const text = (r.content as { text: string }[])[0]!.text;
  const top = [...text.matchAll(/^\d+\. \*\*.*?\*\* `([^`]+)`/gm)].map((m) => m[1]!).slice(0, 5);
  const got = top.map((u) => grades[k.id]?.[u]);
  rows.push({ id: k.id, heldOut: !!k.heldOut, score: got.reduce<number>((n, g) => n + (g ?? 0), 0) / 10, first: got[0] ?? 0, anyGood: got.includes(2), unjudged: got.filter((g) => g === undefined).length, ms: Math.round(performance.now() - t), bytes: Buffer.byteLength(text), top, text });
  console.error(k.id, top.length, Math.round(performance.now() - t));
}
const sum = (l: typeof rows): object => ({ requests: l.length, score: Math.round((l.reduce((n, r) => n + r.score, 0) / (l.length || 1)) * 1000) / 10, firstResultRight: l.filter((r) => r.first === 2).length, noRightResult: l.filter((r) => !r.anyGood).length, unjudged: l.reduce((n, r) => n + r.unjudged, 0) });
const out = { at: new Date().toISOString(), dev: sum(rows.filter((r) => !r.heldOut)), heldOut: sum(rows.filter((r) => r.heldOut)), rows };
if (arg("--out")) writeFileSync(arg("--out")!, JSON.stringify(out, null, 1) + "\n");
for (const r of rows) console.log(`${r.id} ${Math.round(r.score * 100)} first=${r.first} unjudged=${r.unjudged}`);
console.log(JSON.stringify({ dev: out.dev, heldOut: out.heldOut }));
process.exit(0);
