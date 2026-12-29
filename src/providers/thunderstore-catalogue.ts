import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { open, rename } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream";
import { createGunzip, gunzipSync, gzipSync } from "node:zlib";
import type { GameDef } from "../games.ts";
import type { Dependency, ModRecord, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { store } from "../db.ts";
import { rawFetch, readCapped } from "../util/http.ts";
import { log } from "../util/log.ts";
import { subDir } from "../util/paths.ts";
import { iso, record, repoLink, type Provider } from "./base.ts";

/**
 * Keeps a full local copy of one Thunderstore community's catalogue.
 *
 * The site publishes an index of gzip chunks whose URLs contain the SHA-256 of their bytes, so:
 * - a chunk whose hash was already applied is never downloaded again;
 * - every download is verified, and kept on disk until the whole update commits, so an interrupted sync resumes;
 * - an update becomes visible in one transaction: searches see the old catalogue or the new one, never a mixture.
 */
export const BASE = "https://thunderstore.io";
export const FRESH = 6 * 3600_000;
/** Bumped when stored data must be rebuilt from a full read. Version 1 kept only 12 versions per package. */
const FORMAT = 2;
const PARALLEL = 4;
const MAX_CHUNK = 128e6;

export interface RawVersion { full_name: string; version_number: string; description: string; dependencies: string[]; download_url: string; downloads: number; date_created: string; website_url: string; file_size: number; is_active: boolean }
interface RawHead { name: string; full_name: string; owner: string; date_created: string; date_updated: string; rating_score: number; is_deprecated: boolean; has_nsfw_content: boolean; categories: string[] }
interface RawPackage extends RawHead { versions: RawVersion[] }

/** "Team-Package-1.2.3" -> parts. Package names cannot contain hyphens, so the split is unambiguous. */
export function parseDependency(s: string): { team: string; name: string; version: string | null } | null {
  const m = /^([^\s]+)-([^-\s]+)-(\d+\.\d+\.\d+)$/.exec(s) ?? /^([^\s]+)-([^-\s]+)$/.exec(s);
  return m ? { team: m[1]!, name: m[2]!, version: m[3] ?? null } : null;
}
const toDeps = (list: string[], community: string): Dependency[] =>
  list.map((d) => {
    const p = parseDependency(d);
    // An unreadable requirement is still a requirement: report it instead of dropping it.
    return p ? { uid: `thunderstore:${community}/${p.team}-${p.name}`, name: `${p.team}-${p.name}`, kind: "required" as const, range: p.version ? `>=${p.version}` : null } : { uid: null, name: d, kind: "required" as const, range: null };
  });
export const toVersion = (v: RawVersion, community: string): VersionRecord => ({
  id: v.version_number, version: v.version_number, publishedAt: iso(v.date_created), channel: "release", gameVersions: [], loaders: [],
  dependencies: toDeps(v.dependencies, community),
  files: [{ filename: `${v.full_name}.zip`, url: v.download_url, size: v.file_size ?? null, hashes: {}, primary: true }], downloads: v.downloads, changelog: null,
});
function fromPackage(p: RawPackage, community: string, gameKey: string): ModRecord {
  const v = p.versions[0];
  const total = p.versions.reduce((n, x) => n + (x.downloads > 0 ? x.downloads : 0), 0);
  return record({
    provider: "thunderstore", id: `${community}/${p.full_name}`, game: gameKey, name: p.name.replace(/_/g, " "), author: p.owner, summary: v?.description ?? "",
    url: `${BASE}/c/${community}/p/${p.owner}/${p.name}/`, sourceUrl: repoLink(v?.website_url), tags: p.categories,
    downloads: total, likes: p.rating_score >= 0 ? p.rating_score : null, createdAt: iso(p.date_created), updatedAt: iso(p.date_updated), latestVersion: v?.version_number ?? null,
    deprecated: p.is_deprecated, nsfw: p.has_nsfw_content, size: v?.file_size ?? null,
    extra: { versionCount: p.versions.length, depCount: v?.dependencies.length ?? 0, website: v?.website_url || undefined },
  }, v?.dependencies.length ?? 0);
}

// ---- streaming ------------------------------------------------------------

/** Splits a top-level JSON array of objects into the raw bytes of each object, one input buffer at a time. */
class ArrayScanner {
  #depth = 0; #str = false; #esc = false; #open = false; #closed = false;
  #held: Buffer[] = [];
  push(b: Buffer): Buffer[] {
    const out: Buffer[] = [];
    let depth = this.#depth, start = depth > 1 ? 0 : -1, i = 0;
    const n = b.length;
    if (this.#esc) { this.#esc = false; i = 1; }
    let str = this.#str;
    for (; i < n; i++) {
      let ch = b[i]!;
      if (str) {
        // String bodies are most of the document, so this inner loop is the hot path.
        while (ch !== 34 && ch !== 92 && ++i < n) ch = b[i]!;
        if (i >= n) break;
        if (ch === 34) str = false;
        else if (++i >= n) this.#esc = true;
        continue;
      }
      if (ch === 34) { str = true; if (!depth) throw notArray(); }
      else if (ch === 123 || ch === 91) {
        if (!depth) { if (ch !== 91 || this.#open) throw notArray(); this.#open = true; }
        else if (depth === 1) { if (ch !== 123) throw notArray(); start = i; }
        depth++;
      } else if (ch === 125 || ch === 93) {
        if (--depth < 0) throw notArray();
        if (!depth) this.#closed = true;
        else if (depth === 1) {
          const part = b.subarray(start, i + 1);
          out.push(this.#held.length ? Buffer.concat([...this.#held, part]) : part);
          this.#held = [];
          start = -1;
        }
      } else if (!depth && ch > 32) throw notArray();
    }
    if (start >= 0) this.#held.push(b.subarray(start));
    this.#depth = depth;
    this.#str = str;
    return out;
  }
  end(): void { if (!this.#closed) throw new ProviderError("bad_response", "truncated JSON array"); }
}
const notArray = (): ProviderError => new ProviderError("bad_response", "expected a JSON array of packages");
/** Yields each object of a top-level JSON array without holding the document in memory. */
export async function* jsonArrayItems(src: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const s = new ArrayScanner();
  for await (const c of src) for (const item of s.push(Buffer.from(c.buffer, c.byteOffset, c.byteLength))) yield item.toString("utf8");
  s.end();
}

const VERSIONS = Buffer.from('"versions"'), DOWNLOADS = Buffer.from('"downloads"');
/**
 * Package-level fields and total downloads, without parsing every version. Quotes inside JSON strings are always
 * escaped, so a wrong match leaves invalid JSON behind; anything unexpected returns null and gets a full parse.
 */
function peek(b: Buffer): { head: RawHead; downloads: number } | null {
  const at = b.indexOf(VERSIONS);
  if (at < 0) return null;
  let head: RawHead;
  try { head = JSON.parse(`${b.toString("utf8", 0, at)}"versions":0}`) as RawHead; } catch { return null; }
  if (typeof head.full_name !== "string" || typeof head.date_updated !== "string" || typeof head.is_deprecated !== "boolean" || typeof head.rating_score !== "number" || !Array.isArray(head.categories)) return null;
  let downloads = 0;
  for (let i = b.indexOf(DOWNLOADS, at); i >= 0; i = b.indexOf(DOWNLOADS, i)) {
    i += DOWNLOADS.length;
    while (b[i] === 32 || b[i] === 58) i++;
    let n = 0, digits = 0;
    for (; b[i]! >= 48 && b[i]! <= 57; i++, digits++) n = n * 10 + b[i]! - 48;
    if (digits) downloads += n;
    else if (b[i] !== 45) return null; // negative counts are ignored by the full parse too
  }
  return { head, downloads };
}

// ---- downloads ------------------------------------------------------------

const hashOf = (url: string): string | null => /\/sha256\/([0-9a-f]{64})(?![0-9a-f])/i.exec(url)?.[1]?.toLowerCase() ?? null;
const chunkId = (url: string): string => hashOf(url) ?? createHash("sha256").update(url).digest("hex");
const remove = (f: string): void => { try { rmSync(f, { force: true }); } catch { /* still open elsewhere; the age sweep gets it */ } };

/** Downloads one chunk to disk. A verified copy left by an interrupted sync is used as it is. */
async function fetchChunk(url: string, dir: string, signal: AbortSignal | undefined, count: (bytes: number) => void): Promise<string> {
  const want = hashOf(url), kept = join(dir, `${want ?? "unverified"}.gz`);
  if (want && existsSync(kept)) return kept;
  for (let attempt = 0; ; attempt++) {
    const tmp = join(dir, `${randomBytes(8).toString("hex")}.part`);
    try {
      const res = await rawFetch(url, { timeout: 120_000, ...(signal ? { signal } : {}) });
      if (!res.body) throw new ProviderError("bad_response", "empty catalogue chunk");
      const hash = createHash("sha256");
      let size = 0, gzip = false;
      const f = await open(tmp, "w");
      try {
        for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
          if (!size) gzip = c[0] === 0x1f && (c.length < 2 || c[1] === 0x8b);
          size += c.length;
          if (size > MAX_CHUNK) throw new ProviderError("bad_response", "catalogue chunk is implausibly large");
          hash.update(c);
          await f.write(c);
        }
      } finally { await f.close(); }
      if (!size) throw new ProviderError("bad_response", "empty catalogue chunk");
      count(size);
      // The published hash covers the gzip bytes. A transport that already unpacked them cannot be verified or kept.
      if (!want || !gzip) return tmp;
      if (hash.digest("hex") !== want) throw new ProviderError("bad_response", "catalogue chunk does not match its published hash");
      await rename(tmp, kept).catch((e: unknown) => { if (!existsSync(kept)) throw e; remove(tmp); });
      return kept;
    } catch (e) {
      remove(tmp);
      signal?.throwIfAborted();
      // rawFetch retries failed requests; this covers a body that broke off or arrived damaged.
      if (attempt >= 2 || (e instanceof ProviderError && e.message !== "catalogue chunk does not match its published hash")) throw e instanceof ProviderError ? e : new ProviderError("down", "catalogue download was interrupted");
      log("info", `thunderstore chunk retry ${attempt + 1}`);
    }
  }
}
async function* readChunk(file: string): AsyncGenerator<Buffer[]> {
  const f = await open(file);
  const magic = Buffer.alloc(2);
  try { await f.read(magic, 0, 2, 0); } finally { await f.close(); }
  const raw = createReadStream(file, { highWaterMark: 64 * 1024 });
  const src = magic[0] === 0x1f && magic[1] === 0x8b ? pipeline(raw, createGunzip({ chunkSize: 64 * 1024 }), () => { /* the reader sees the error */ }) : raw;
  const s = new ArrayScanner();
  for await (const c of src as AsyncIterable<Buffer>) yield s.push(c);
  s.end();
}

// ---- state ----------------------------------------------------------------

/** What the last applied update did. */
export interface SyncReport { at: number; added: string[]; removed: string[]; deprecated: string[]; counts: { added: number; updated: number; removed: number; deprecated: number }; chunks: { total: number; downloaded: number; reused: number }; bytes: number; ms: number }
export interface SyncState { at: number; chunks: string[]; total: number; v?: number; last?: SyncReport }
/** A package the catalogue used to list: when it was last seen, and when its absence was noticed. */
export interface Tombstone { seen: number; gone: number }
const stateKey = (c: string): string => `ts-sync:${c}`;
const rebuildKey = (c: string): string => `ts-rebuild:${c}`;
const goneKey = (c: string): string => `ts-gone:${c}`;
const chunkKey = (c: string, id: string): string => `ts-chunk:${c}:${id}`;
const MAX_TOMBSTONES = 5000, MAX_LISTED = 100;

export const syncState = (community: string): SyncState | null => store().kv<SyncState>(stateKey(community));
export const removedPackages = (community: string): Record<string, Tombstone> => store().kv<Record<string, Tombstone>>(goneKey(community)) ?? {};

interface Old { updated: string | null; downloads: number | null; deprecated: number; nsfw: number; tags: string; likes: number | null; history: number | null }
/** Counters tick constantly; rewriting the text index for a few extra downloads or likes would waste a full write. */
const near = (now: number, was: number | null, slack: number): boolean => was !== null && Math.abs(now - was) <= was * 0.1 + slack;
const same = (o: Old, m: { updatedAt: string | null; deprecated: boolean; nsfw: boolean; tags: string[]; downloads: number; likes: number | null }): boolean =>
  o.updated === m.updatedAt && o.deprecated === (m.deprecated ? 1 : 0) && o.nsfw === (m.nsfw ? 1 : 0) && near(m.downloads, o.downloads, 50) && (m.likes === null || near(m.likes, o.likes, 5)) && o.tags === JSON.stringify(m.tags);

type SyncCtx = Parameters<NonNullable<Provider["sync"]>>[1];
type SyncResult = { added: number; total: number; skipped: boolean };

async function readIndex(community: string, ctx: SyncCtx): Promise<string[]> {
  const res = await rawFetch(`${BASE}/c/${community}/api/v1/package-listing-index/`, { timeout: 30_000, ...(ctx.signal ? { signal: ctx.signal } : {}) });
  let raw = Buffer.from(await readCapped(res, 8e6));
  let list: unknown;
  try {
    if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw, { maxOutputLength: 32e6 });
    list = JSON.parse(raw.toString("utf8"));
  } catch { throw new ProviderError("bad_response", "unreadable catalogue index"); }
  if (!Array.isArray(list) || !list.length || !list.every((u) => typeof u === "string" && URL.canParse(u) && new URL(u).protocol === "https:")) throw new ProviderError("bad_response", "unexpected catalogue index");
  return [...new Set(list as string[])];
}

async function doSync(game: GameDef, ctx: SyncCtx): Promise<SyncResult> {
  const community = game.ids.thunderstore!, prefix = `thunderstore:${community}/`;
  const db = store();
  const prev = syncState(community);
  // An older format stays searchable; its missing version history fills in on the next due sync.
  if (!ctx.force && prev && Date.now() - prev.at < FRESH) return { added: 0, total: prev.total, skipped: true };
  const started = Date.now();
  const urls = await readIndex(community, ctx);
  const rebuild = prev?.v !== FORMAT;
  // Unchanged catalogue: nothing to download or compare, as long as the rows are still there.
  if (!rebuild && urls.length === prev!.chunks.length && urls.every((u) => prev!.chunks.includes(u)) && (db.q("SELECT count(*) n FROM mods WHERE uid>=? AND uid<?").get(prefix, `thunderstore:${community}0`) as { n: number }).n >= prev!.total) {
    db.setKv(stateKey(community), { ...prev!, chunks: urls, at: started });
    return { added: 0, total: prev!.total, skipped: true };
  }

  // Every package row that exists now. "0" is the character after "/", so this is a prefix scan on the unique index.
  const have = new Set<string>();
  for (const r of db.q("SELECT uid FROM mods WHERE uid>=? AND uid<?").iterate(prefix, `thunderstore:${community}0`) as Iterable<{ uid: string }>) have.add(r.uid.slice(prefix.length));
  // What the previous catalogue listed. A row the site never listed (say, a brand-new page read on its own) is not "removed".
  const listed = new Set<string>(rebuild ? have : prev!.chunks.flatMap((u) => db.kv<string[]>(chunkKey(community, chunkId(u))) ?? []));
  const names = new Set<string>();
  const todo: string[] = [], keep = new Set<string>(), fresh = new Map<string, string[]>();
  for (const url of urls) {
    const id = chunkId(url), known = rebuild ? null : db.kv<string[]>(chunkKey(community, id));
    // Rows can vanish behind the sync's back (a rebuilt database); then the chunk is simply read again.
    if (known?.every((n) => have.has(n))) { keep.add(id); for (const n of known) names.add(n); } else todo.push(url);
  }
  const dir = subDir("thunderstore-chunks");
  for (const f of readdirSync(dir)) { try { if (statSync(join(dir, f)).mtimeMs < started - 864e5) remove(join(dir, f)); } catch { /* another process removed it */ } }
  // Version histories written since this moment are already complete, which is how an interrupted rebuild resumes.
  let since = 0;
  if (rebuild) {
    const open = db.kv<{ at: number }>(rebuildKey(community));
    since = open?.at ?? started;
    if (!open) db.setKv(rebuildKey(community), { at: since });
  }

  const find = db.q("SELECT updated, downloads, deprecated, json_extract(json,'$.nsfw') nsfw, json_extract(json,'$.tags') tags, json_extract(json,'$.likes') likes, (SELECT fetched FROM versions WHERE versions.uid=mods.uid) history FROM mods WHERE uid=?");
  const mods: ModRecord[] = [], histories: [string, Buffer][] = [], nowDeprecated: string[] = [], files: string[] = [];
  let changed = 0, bytes = 0, done = keep.size;
  const consider = (item: Buffer, into: string[]): void => {
    const quick = peek(item);
    let p: RawPackage | null = null;
    const full = (): RawPackage => (p ??= JSON.parse(item.toString("utf8")) as RawPackage);
    const h = quick?.head ?? full(), uid = prefix + h.full_name;
    if (typeof h.full_name !== "string" || !h.full_name) throw new ProviderError("bad_response", "catalogue entry without a name");
    into.push(h.full_name);
    const old = have.has(h.full_name) ? (find.get(uid) as unknown as Old | undefined) : undefined;
    const historyDue = !old || old.history === null || (rebuild && old.history < since);
    if (old && !historyDue && quick && same(old, { updatedAt: iso(h.date_updated), deprecated: h.is_deprecated, nsfw: h.has_nsfw_content, tags: h.categories, downloads: quick.downloads, likes: h.rating_score >= 0 ? h.rating_score : null })) return;
    const m = fromPackage(full(), community, game.key);
    if (historyDue || old!.updated !== m.updatedAt) {
      // Held compressed: as objects, the histories of busy packages take hundreds of megabytes until the update commits.
      // Version by version: a modpack with hundreds of releases lists millions of requirement strings in all.
      histories.push([uid, gzipSync(`[${full().versions.map((v) => JSON.stringify(toVersion(v, community))).join(",")}]`)]);
    }
    if (old && same(old, { ...m, downloads: m.downloads ?? 0 })) return;
    if (old && !old.deprecated && m.deprecated) nowDeprecated.push(h.full_name);
    mods.push(m);
  };
  const writeMods = (): void => { changed += db.putMods(mods); mods.length = 0; };
  // The same row format Store.putVersions writes, from bytes compressed ahead of the transaction.
  const writeHistories = (): void => {
    const insert = db.q("INSERT OR REPLACE INTO versions(uid,data,fetched) VALUES(?,?,?)");
    for (const [uid, data] of histories) insert.run(uid, data, Date.now());
    histories.length = 0;
  };

  const jobs: Promise<string>[] = [];
  const get = (i: number): Promise<string> => {
    const j = (jobs[i] ??= fetchChunk(todo[i]!, dir, ctx.signal, (n) => { bytes += n; }));
    j.catch(() => { /* reported when its turn comes */ });
    return j;
  };
  const firstTime = !prev;
  try {
    for (let i = 0; i < todo.length; i++) {
      for (let k = i; k < Math.min(todo.length, i + PARALLEL); k++) void get(k);
      let file = await get(i);
      // Another Mod Atlas process finishing the same catalogue may have cleaned this up already.
      if (!existsSync(file)) file = await fetchChunk(todo[i]!, dir, ctx.signal, (n) => { bytes += n; });
      files.push(file);
      const list: string[] = [];
      try {
        let n = 0, pending = 0;
        for await (const items of readChunk(file)) {
          for (const item of items) {
            consider(item, list);
            pending += item.length;
            // Huge packages cluster at the top of the catalogue, so batches are bounded by bytes as well as count.
            if (++n % 100 && pending < 2e6) continue;
            pending = 0;
            // The first copy of a game has no older one to protect, so it is written as it arrives. A rebuild adds missing
            // history early too: extra old versions never contradict what is shown.
            if (firstTime) db.tx(() => { writeMods(); writeHistories(); });
            else if (rebuild) db.tx(writeHistories);
            await new Promise((f) => setImmediate(f));
            ctx.signal?.throwIfAborted();
          }
        }
      } catch (e) {
        if (!ctx.signal?.aborted) remove(file); // never resume from a file that could not be read
        if (e instanceof SyntaxError || /^Z_/.test(String((e as { code?: string }).code))) throw new ProviderError("bad_response", "unreadable catalogue chunk");
        throw e;
      }
      for (const n of list) names.add(n);
      fresh.set(chunkId(todo[i]!), list);
      ctx.onProgress?.(++done, urls.length, `${names.size} packages${keep.size ? `, ${keep.size} of ${urls.length} parts unchanged` : ""}`);
    }
  } catch (e) {
    await Promise.allSettled(jobs); // finished downloads stay on disk for the next attempt
    if (ctx.signal?.aborted) throw new ProviderError("cancelled", "catalogue sync cancelled; the next one resumes from the parts already downloaded");
    throw e;
  }
  if (!names.size && prev?.total) throw new ProviderError("bad_response", "the site returned an empty catalogue; keeping the previous one");

  const applied = db.tx((): boolean => {
    // Another process may have applied a catalogue while this one was reading. Its result stands.
    if ((syncState(community)?.at ?? 0) !== (prev?.at ?? 0)) return false;
    const added = prev ? [...names].filter((n) => !have.has(n)) : [];
    writeMods();
    writeHistories();
    const removed = [...listed].filter((n) => !names.has(n) && have.has(n));
    for (const n of removed) {
      db.q("UPDATE mods SET seen_at=0, game=? WHERE uid=?").run(game.key, prefix + n);
      db.q("DELETE FROM versions WHERE uid=?").run(prefix + n);
    }
    if (removed.length) db.prune("thunderstore", game.key, 1);
    if (prev) {
      const gone = removedPackages(community);
      for (const n of Object.keys(gone)) if (names.has(n)) delete gone[n];
      for (const n of removed) gone[n] = { seen: prev.at, gone: started };
      db.setKv(goneKey(community), Object.fromEntries(Object.entries(gone).sort((a, b) => b[1].gone - a[1].gone).slice(0, MAX_TOMBSTONES)));
    }
    for (const [id, list] of fresh) db.setKv(chunkKey(community, id), list);
    const live = new Set([...keep, ...fresh.keys()].map((id) => chunkKey(community, id)));
    const base = chunkKey(community, "");
    for (const { k } of db.q("SELECT k FROM kv WHERE k>=? AND k<?").all(base, base.slice(0, -1) + ";") as { k: string }[]) if (!live.has(k)) db.q("DELETE FROM kv WHERE k=?").run(k);
    db.q("DELETE FROM kv WHERE k=?").run(rebuildKey(community));
    const last: SyncReport = {
      at: started, added: added.slice(0, MAX_LISTED), removed: prev ? removed.slice(0, MAX_LISTED) : [], deprecated: nowDeprecated.slice(0, MAX_LISTED),
      counts: { added: prev ? added.length : names.size, updated: Math.max(0, changed - (prev ? added.length : names.size)), removed: prev ? removed.length : 0, deprecated: nowDeprecated.length },
      chunks: { total: urls.length, downloaded: fresh.size, reused: keep.size }, bytes, ms: Date.now() - started,
    };
    db.setKv(stateKey(community), { at: started, chunks: urls, total: names.size, v: FORMAT, last } satisfies SyncState);
    return true;
  });
  files.forEach(remove);
  if (!applied) return { added: 0, total: syncState(community)?.total ?? names.size, skipped: true };
  return { added: changed, total: names.size, skipped: false };
}

const syncing = new Map<string, Promise<SyncResult>>();
export const syncCatalogue: NonNullable<Provider["sync"]> = (game, ctx) => {
  const k = game.ids.thunderstore!;
  const running = syncing.get(k);
  if (running) return running;
  const p = doSync(game, ctx).finally(() => syncing.delete(k));
  syncing.set(k, p);
  return p;
};
