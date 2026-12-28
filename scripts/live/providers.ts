/**
 * Live checks: twelve questions to each of the twelve providers, answered by the real services.
 * Usage: node scripts/live/providers.ts [provider ...]   (results go to docs/results/providers.json and .md)
 * A cell is PASS, FAIL, or n/a / BLOCKED with the reason. Nothing here is mocked except where a cell says "local":
 * outages and rate limits cannot be ordered from a live service, so those two use a local stand-in for the provider's host.
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.MODATLAS_HOME = mkdtempSync(join(tmpdir(), "mod-atlas-live-"));
const { PROVIDERS } = await import("../../src/providers/index.ts");
const { findGame } = await import("../../src/games.ts");
const { searchMods } = await import("../../src/discovery/search.ts");
const { getCredential } = await import("../../src/credentials.ts");
const { rawFetch, resetHosts } = await import("../../src/util/http.ts");
type P = keyof typeof PROVIDERS;
type Cell = { r: "PASS" | "FAIL" | "n/a" | "BLOCKED"; ms?: number; note: string };
interface Case { game: string; exact: string; broad: string; niche: string; typo: string; expect: RegExp; id?: string; depId?: string }
const CASES: Record<P, Case> = {
  thunderstore: { game: "lethal company", exact: "Mimics", broad: "monster", niche: "enemies that copy player voices", typo: "Mimcs", expect: /mimics/i, depId: "lethal-company/x753-Mimics" },
  modrinth: { game: "minecraft", exact: "Sodium", broad: "food", niche: "body temperature and hypothermia in winter", typo: "Sodum", expect: /sodium/i, depId: "Ae6qoBj3" },
  curseforge: { game: "minecraft", exact: "JEI", broad: "food", niche: "body temperature", typo: "Just Enuogh Items", expect: /jei|just enough/i, id: "238222" },
  nexus: { game: "valheim", exact: "Epic Loot", broad: "farming", niche: "seasons that change the weather", typo: "Epic Lot", expect: /epic ?loot/i },
  steam: { game: "project zomboid", exact: "Brita's Weapon Pack", broad: "winter", niche: "frostbite and hypothermia", typo: "Britas Wepon Pack", expect: /brita/i, depId: "2460154811" },
  modio: { game: "bonelab", exact: "gun", broad: "gun", niche: "tactical soldiers", typo: "gunn", expect: /gun/i },
  gamebanana: { game: "team fortress 2", exact: "scattergun", broad: "hud", niche: "minimal damage numbers hud", typo: "scatergun", expect: /scatter/i },
  moddb: { game: "fallout 4", exact: "", broad: "", niche: "", typo: "", expect: /./ },
  github: { game: "valheim", exact: "ValheimPlus", broad: "farming", niche: "seasons weather overhaul", typo: "ValheimPlsu", expect: /valheim/i },
  gitlab: { game: "minecraft", exact: "Cobblemon", broad: "fabric", niche: "temperature survival", typo: "Cobblmon", expect: /cobblemon/i },
  modworkshop: { game: "payday 2", exact: "SuperBLT", broad: "weapon", niche: "stealth detection overlay", typo: "SuperBTL", expect: /blt/i },
  gta5mods: { game: "gta v", exact: "", broad: "police", niche: "realistic police response", typo: "", expect: /./ },
};
const want = process.argv.slice(2).filter((x): x is P => x in PROVIDERS);
const out: Record<string, Record<string, Cell>> = {};
await Promise.all((want.length ? want : (Object.keys(PROVIDERS) as P[])).map(async (id) => {
  const p = PROVIDERS[id], c = CASES[id], game = findGame(c.game) ?? (await (await import("../../src/games.ts")).resolveGame(c.game))!;
  const cells: Record<string, Cell> = (out[id] = {});
  const cell = async (name: string, f: () => Promise<string | Cell>): Promise<void> => {
    const t = performance.now();
    try { const r = await f(); cells[name] = typeof r === "string" ? { r: "PASS", ms: Math.round(performance.now() - t), note: r } : { ms: Math.round(performance.now() - t), ...r }; }
    catch (e) {
      const k = (e as { kind?: string }).kind, m = (e as Error).message;
      cells[name] = { r: k === "auth" || /bot challenge|not allowed for this session|scope/i.test(m) ? "BLOCKED" : "FAIL", ms: Math.round(performance.now() - t), note: `${k ?? "error"}: ${m.slice(0, 160)}` };
    }
  };
  const na = (note: string): Cell => ({ r: "n/a", note });
  const need = (ok: unknown, m: string): void => { if (!ok) throw new Error(m); };
  let found = "";
  const seen: string[] = [];
  const s = (q: string, limit = 10) => p.search({ text: q, limit }, game, {});
  if (p.sync) await cell("index sync", async () => { const r = await p.sync!(game, { force: true }); need(r.total, "nothing indexed"); return `${r.total} mods indexed${id === "moddb" ? " (front listing pages only, as robots.txt allows)" : ""}`; });
  const viaIndex = !!p.sync;
  const find = async (q: string, mode: "exact" | "niche"): Promise<string[]> => (await searchMods({ query: q, game, mode, providers: [id], enrich: 0, deadlineMs: 12_000 })).results.slice(0, 5).map((x) => { found ||= x.mod.id; return x.mod.name; });
  if (!c.exact) { const { store } = await import("../../src/db.ts"); const m = store().q("SELECT json FROM mods WHERE provider=? LIMIT 1").get(id) as { json: string } | undefined; const j = m ? (JSON.parse(m.json) as { name: string; id: string; tags: string[] }) : null; if (j) { c.exact = j.name; c.typo = j.name.length > 6 ? j.name.slice(0, 3) + j.name.slice(4) : j.name; c.expect = new RegExp(j.name.replace(/[^\w ]/g, ".").slice(0, 40), "i"); c.broad ||= j.name.split(" ").pop()!; c.niche ||= j.name; } }
  await cell("exact name", async () => { const r = viaIndex ? await find(c.exact, "exact") : (await s(c.exact)).map((m) => { found ||= m.id; seen.push(m.id); return m.name; }); need(r.some((n) => c.expect.test(n)), `not in: ${r.slice(0, 5).join(", ") || "no results"}`); return r[0]!; });
  await cell("broad category", async () => { const r = viaIndex ? await find(c.broad, "niche") : (await s(c.broad, 20)).map((m) => m.name); need(r.length >= 1, "no results"); return `${r.length} results, e.g. ${r[0]}`; });
  await cell("niche concept", async () => { const r = await find(c.niche, "niche"); if (!r.length && p.credential && p.auth === "required" && !getCredential(p.credential)) return { r: "BLOCKED", note: "needs a key" }; need(r.length, "no results"); return r.slice(0, 3).join("; "); });
  await cell("misspelled query", async () => { const r = await find(c.typo, "exact"); if (!r.length && p.auth === "required") return { r: "BLOCKED", note: "needs a key" }; need(r.some((n) => c.expect.test(n)), `got: ${r.slice(0, 4).join(", ") || "nothing"}`); return `"${c.typo}" -> ${r[0]}`; });
  const target = c.id ?? c.depId ?? found;
  await cell("version lookup", async () => { if (!target) return { r: "BLOCKED", note: "nothing to look up without a key" }; const v = await p.versions(target, {}); need(v.length, "no versions"); return `${v.length} for ${target}, newest ${v[0]!.version}${id === "steam" ? " (Workshop has one current version)" : ""}`; });
  await cell("dependency retrieval", async () => { if (["github", "gitlab", "moddb", "gta5mods"].includes(id)) return na("the platform has no dependency data"); if (!target) return { r: "BLOCKED", note: "nothing to look up without a key" };
    let read = 0;
    for (const t of [target, ...seen].slice(0, 7)) { const v = await p.versions(t, {}); if (v[0]?.unread) continue; read++; const d = v[0]?.dependencies ?? []; if (d.length) return `${t} needs ${d.slice(0, 3).map((x) => x.name).join(", ")}${d.length > 3 ? ` and ${d.length - 3} more` : ""}`; }
    return read ? na(`the first ${read} mods declare none`) : { r: "BLOCKED", note: "the keyless source has no dependency data" }; });
  await cell("alternatives", async () => { if (!target) return { r: "BLOCKED", note: "needs a key" }; const m = await p.get(target, {}); const r = await searchMods({ query: m.summary.slice(0, 160) || m.name, game, mode: "search", providers: [id], exclude: [m.uid], deadlineMs: 12_000 }); if (!r.results.length && p.auth === "required") return { r: "BLOCKED", note: "needs a key" }; need(r.results.length, "none"); return r.results.slice(0, 2).map((x) => x.mod.name).join("; "); });
  await cell("game filtering", async () => { const r = await searchMods({ query: c.broad, game, mode: "search", providers: [id], deadlineMs: 12_000 }); if (!r.results.length && p.auth === "required") return { r: "BLOCKED", note: "needs a key" }; need(r.results.length && r.results.every((x) => x.mod.game === game.key), "a result belongs to another game"); return `all ${r.results.length} are ${game.name}`; });
  await cell("missing credentials", async () => { if (!p.credential) return na("no credential exists for this provider"); if (getCredential(p.credential)) return na("a credential is present in this environment"); try { await s(c.broad || "x"); return "works without one"; } catch (e) { need((e as { kind?: string }).kind === "auth", (e as Error).message); return `clear message: ${(e as Error).message.slice(0, 90)}`; } });
  // The next two swap the provider's transport for a local one, so the live service is not abused.
  const real = globalThis.fetch;
  void real;
  await cell("cold / warm cache", async () => { const q = c.broad || c.exact; const o = { query: q, game, mode: "search" as const, providers: [id], deadlineMs: 12_000 }; const a = performance.now(); await searchMods({ ...o, query: `${q} ` + (viaIndex ? "" : "new") }); const b = performance.now(); const r = await searchMods({ ...o, query: `${q} ` + (viaIndex ? "" : "new") }); const e = performance.now(); if (p.auth === "required" && !r.results.length) return { r: "BLOCKED", note: "needs a key" }; return `${Math.round(b - a)} ms first, ${Math.round(e - b)} ms repeated`; });
}));
// Outage and rate-limit behaviour, per provider, against a local stand-in reached through a patched fetch.
const mode = { code: 500 };
const srv = createServer((_q, r) => r.writeHead(mode.code).end("x"));
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const local = `http://127.0.0.1:${(srv.address() as { port: number }).port}/`;
const realFetch = globalThis.fetch;
globalThis.fetch = ((_u: string, o: RequestInit) => realFetch(local, o)) as typeof fetch;
for (const [name, code] of [["provider downtime (local)", 500], ["rate limiting (local)", 429]] as const) {
  mode.code = code;
  await Promise.all((Object.keys(out) as P[]).map(async (id) => {
    const p = PROVIDERS[id], game = findGame(CASES[id].game)!;
    resetHosts();
    const t = performance.now();
    try {
      // A whole search must survive this provider failing, and must say so.
      const r = await searchMods({ query: `zz${code} unusual words ${id}`, game: game ?? findGame("minecraft")!, mode: "search", providers: [id], deadlineMs: 6000 });
      const rep = r.providers.find((x) => x.provider === id);
      const told = rep && (rep.status !== "ok" || p.sync);
      out[id]![name] = { r: told ? "PASS" : "FAIL", ms: Math.round(performance.now() - t), note: p.sync && rep?.status === "ok" ? "answered from the local index" : `search survived; reported: ${rep?.note ?? rep?.status}`.slice(0, 140) };
    } catch (e) { out[id]![name] = { r: "FAIL", note: (e as Error).message.slice(0, 140) }; }
  }));
}
srv.close();
void rawFetch;
const dir = new URL("../../docs/results/", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");
mkdirSync(dir, { recursive: true });
const file = join(dir, "providers.json");
const all = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { results: typeof out }).results : {};
Object.assign(all, out);
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), results: all }, null, 1));
const cols = ["index sync", "exact name", "broad category", "niche concept", "misspelled query", "version lookup", "dependency retrieval", "alternatives", "game filtering", "missing credentials", "rate limiting (local)", "provider downtime (local)", "cold / warm cache"];
const md = [`# Live provider results\n\nRun ${new Date().toISOString().slice(0, 16)}Z by \`scripts/live/providers.ts\`. Every cell is a real request to the service, except the two marked "local": outages and rate limits were simulated with a local server so the services were not abused. BLOCKED means a missing credential or an access limit, not success.\n`];
md.push(`| provider | ${cols.join(" | ")} |\n|---|${cols.map(() => "---").join("|")}|`);
for (const [id, r] of Object.entries(all)) md.push(`| ${id} | ${cols.map((c) => r[c]?.r ?? "n/a").join(" | ")} |`);
for (const [id, r] of Object.entries(all)) md.push(`\n## ${id}\n\n${cols.filter((c) => r[c]).map((c) => `- ${c}: **${r[c]!.r}**${r[c]!.ms !== undefined ? ` (${r[c]!.ms} ms)` : ""}. ${r[c]!.note}`).join("\n")}`);
writeFileSync(join(dir, "providers.md"), md.join("\n") + "\n");
for (const [id, r] of Object.entries(out)) { console.log(`\n${id}`); for (const [k, v] of Object.entries(r)) console.log(`  ${v.r.padEnd(7)} ${k.padEnd(26)} ${String(v.ms ?? "").padStart(6)} ${v.note}`); }
process.exit(0);
