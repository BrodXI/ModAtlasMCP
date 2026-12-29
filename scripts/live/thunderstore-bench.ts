/**
 * Measures Thunderstore catalogue synchronisation against recorded real catalogues, so two source trees see identical input.
 *   node scripts/live/thunderstore-bench.ts record <dir> [community...]         download today's catalogues
 *   node scripts/live/thunderstore-bench.ts run <dir> <repo-root> [community...] measure the tree at <repo-root>, print JSON lines
 * Times exclude the network: files are served from disk through a stubbed fetch, and requests and bytes are counted there.
 */
import { createHash } from "node:crypto";
import { execFileSync, fork } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const COMMUNITIES = ["bonelab", "repo", "valheim", "lethal-company"];
const CDN = "https://ccdn.thunderstore.io/live/blob-storage/sha256/";
type Pkg = { date_updated: string; versions: { version_number: string; full_name: string; downloads: number; date_created: string }[] };
const [mode, dirArg, ...rest] = process.argv.slice(2);
const dir = resolve(dirArg ?? ".");
const blob = (url: string): string => join(dir, "blobs", url.split("/").at(-1)!);
const index = (c: string, v: string): string[] => JSON.parse(readFileSync(join(dir, `${c}.${v}.json`), "utf8")) as string[];

/** Counters tick on every package; every `every`-th package also gets a new version. */
function touch(url: string, every: number): string {
  const list = JSON.parse(gunzipSync(readFileSync(blob(url))).toString()) as Pkg[];
  list.forEach((p, i) => {
    const v = p.versions[0]!;
    v.downloads++;
    if (i % every) return;
    const n = v.version_number.split(".").map(Number);
    const next = `${n[0]}.${n[1]}.${n[2]! + 1}`;
    const at = "2026-12-29T23:00:00.000000+00:00";
    p.versions.unshift({ ...v, version_number: next, full_name: v.full_name.slice(0, -v.version_number.length) + next, downloads: 0, date_created: at });
    p.date_updated = at;
  });
  const body = gzipSync(JSON.stringify(list), { level: 6 });
  const out = `${CDN}${createHash("sha256").update(body).digest("hex")}.blob`;
  writeFileSync(blob(out), body);
  return out;
}

if (mode === "record") {
  mkdirSync(join(dir, "blobs"), { recursive: true });
  for (const c of rest.length ? rest : COMMUNITIES) {
    const r = await fetch(`https://thunderstore.io/c/${c}/api/v1/package-listing-index/`);
    let b = Buffer.from(await r.arrayBuffer());
    if (b[0] === 0x1f) b = gunzipSync(b);
    const urls = JSON.parse(b.toString()) as string[];
    // curl keeps the stored gzip bytes; fetch would decode them.
    for (const u of urls) if (!existsSync(blob(u))) execFileSync("curl", ["-sf", "-o", blob(u), u]);
    writeFileSync(join(dir, `${c}.base.json`), JSON.stringify(urls));
    const mid = Math.floor(urls.length / 2);
    writeFileSync(join(dir, `${c}.one.json`), JSON.stringify(urls.map((u, i) => (i === mid ? touch(u, 200) : u))));
    writeFileSync(join(dir, `${c}.full.json`), JSON.stringify(urls.map((u) => touch(u, 200))));
    console.log(c, urls.length, "chunks");
  }
} else if (mode === "run") {
  const [root, ...cs] = rest;
  for (const c of cs.length ? cs : COMMUNITIES) {
    const home = mkdtempSync(join(tmpdir(), "ts-bench-"));
    // A fresh process per scenario keeps one scenario's peak memory out of the next.
    for (const scenario of ["cold", "unchanged", "one", "full"]) await new Promise<void>((ok, bad) => {
      fork(new URL(import.meta.url), ["child", dir, resolve(root!), c, scenario], { env: { ...process.env, MODATLAS_HOME: home } }).on("exit", (n) => (n ? bad(new Error(`${c} ${scenario} failed`)) : ok()));
    });
    rmSync(home, { recursive: true });
  }
} else if (mode === "child") {
  const [root, c, scenario] = rest as [string, string, string];
  const urls = index(c, scenario === "cold" || scenario === "unchanged" ? "base" : scenario);
  let requests = 0, bytes = 0;
  globalThis.fetch = (async (u: string | URL) => {
    requests++;
    if (String(u).includes("package-listing-index")) { const b = gzipSync(JSON.stringify(urls)); bytes += b.length; return new Response(b); }
    bytes += statSync(blob(String(u))).size;
    return new Response(Readable.toWeb(createReadStream(blob(String(u)))) as never);
  }) as typeof fetch;
  const at = (f: string): string => pathToFileURL(join(root, "src", f)).href;
  const { thunderstore } = await import(at("providers/thunderstore.ts")) as typeof import("../../src/providers/thunderstore.ts");
  const { findGame } = await import(at("games.ts")) as typeof import("../../src/games.ts");
  const { store } = await import(at("db.ts")) as typeof import("../../src/db.ts");
  const game = await findGame(c);
  const db = store();
  // Longest stretch the server could not have answered anything else.
  let last = performance.now(), stall = 0;
  const beat = setInterval(() => { const n = performance.now(); stall = Math.max(stall, n - last - 5); last = n; }, 5);
  const t = performance.now(), cpu = process.cpuUsage();
  const r = await thunderstore.sync!(game as never, { force: true });
  const ms = performance.now() - t, used = process.cpuUsage(cpu);
  clearInterval(beat);
  stall = Math.max(stall, performance.now() - last);
  const n = (sql: string): number => Number(Object.values(db.db.prepare(sql).get() as object)[0]);
  console.log(JSON.stringify({ community: c, scenario, ms: Math.round(ms), cpuMs: Math.round((used.user + used.system) / 1000), stallMs: Math.round(stall), peakMb: Math.round(process.resourceUsage().maxRSS / 1024), requests, bytes, changed: r.added, total: r.total, rows: n("SELECT count(*) FROM mods"), dbMb: Math.round(n("SELECT page_count*page_size FROM pragma_page_count, pragma_page_size") / 1e5) / 10 }));
  db.close();
} else throw new Error("use record or run");
