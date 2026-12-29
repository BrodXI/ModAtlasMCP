import { createRequire } from "node:module";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { ModRecord, ProviderId, VersionRecord } from "./types.ts";
import { dataDir } from "./util/paths.ts";
import { editDistance, normName, splitName, stem, words } from "./util/text.ts";

// node:sqlite announces itself as experimental on every start; that line is noise in an MCP client's log.
const emit = process.emitWarning;
process.emitWarning = ((w: string | Error, ...a: unknown[]) => {
  if (String(w instanceof Error ? w.message : w).includes("SQLite")) return;
  (emit as (...x: unknown[]) => void).call(process, w, ...a);
}) as typeof process.emitWarning;
const { DatabaseSync: Sqlite } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const SCHEMA = 3;
// API Terms §3.1: no saved/cached CurseForge API/Widget payloads or serving past index copies.
// Existing databases and user-created packs remain intact.
// mod.io has its own bounded public-only history with expiry/revocation. The unrestricted
// legacy full-text catalog must never extend or override that provider's visibility rules.
const restrictedProvider = (id: ProviderId): boolean => id === "curseforge" || id === "modio";
const restrictedUid = (uid: string): boolean => uid.startsWith("curseforge:") || uid.startsWith("modio:");
const noPersistKey = (k: string): boolean => /(?:^|[/:.])(?:api\.curseforge\.com|(?:[a-z0-9-]+\.)?cfwidget\.com|(?:[a-z0-9-]+\.)?forgecdn\.net)(?:[/:?]|$)/i.test(k) || /[?&](?:api_key|access_token|signature|x-amz-signature|token)=/i.test(k);

export class Store {
  db: DatabaseSync;
  #legacyRestricted = false;
  #stmts = new Map<string, StatementSync>();
  constructor(file = join(dataDir(), "atlas.db")) {
    this.db = new Sqlite(file);
    // Several MCP clients may share one database, so writers wait instead of failing.
    this.db.exec("PRAGMA busy_timeout=8000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8000; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF;");
    const v = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (v !== 0 && v !== SCHEMA) {
      // Everything except packs can be downloaded again, so only packs survive a schema change.
      this.db.exec("DROP TABLE IF EXISTS mods; DROP TABLE IF EXISTS mods_fts; DROP TABLE IF EXISTS names_tri; DROP TABLE IF EXISTS versions; DROP TABLE IF EXISTS http_cache; DROP TABLE IF EXISTS kv; DROP TABLE IF EXISTS mods_vocab;");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mods(
        rid INTEGER PRIMARY KEY, uid TEXT UNIQUE NOT NULL, provider TEXT NOT NULL, game TEXT, norm TEXT NOT NULL,
        updated TEXT, downloads INTEGER, deprecated INTEGER NOT NULL, json TEXT NOT NULL, body BLOB, body_at INTEGER, seen_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS mods_norm ON mods(norm);
      CREATE INDEX IF NOT EXISTS mods_game ON mods(game, provider);
      CREATE VIRTUAL TABLE IF NOT EXISTS mods_fts USING fts5(name, summary, tags, author, body, content='', contentless_delete=1, tokenize='porter unicode61 remove_diacritics 2');
      CREATE VIRTUAL TABLE IF NOT EXISTS names_tri USING fts5(name, content='', contentless_delete=1, tokenize='trigram');
      CREATE VIRTUAL TABLE IF NOT EXISTS mods_vocab USING fts5vocab(mods_fts, row);
      CREATE TABLE IF NOT EXISTS versions(uid TEXT PRIMARY KEY, data BLOB NOT NULL, fetched INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS http_cache(key TEXT PRIMARY KEY, etag TEXT, body BLOB, fetched INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS http_exp ON http_cache(expires);
      CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS packs(id TEXT PRIMARY KEY, name TEXT, game TEXT, json TEXT NOT NULL, updated INTEGER NOT NULL);
      PRAGMA user_version=${SCHEMA};`);
    this.#legacyRestricted = !!this.q("SELECT 1 FROM mods WHERE provider IN ('curseforge','modio') LIMIT 1").get();
  }
  q(sql: string): StatementSync {
    let s = this.#stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      // FTS5 leaves its own 64-bit row ids (above 2^53 for deleted rows) in last_insert_rowid. run() returns that id even
      // for an unrelated UPDATE, and Node 26 throws on it where older versions silently round it. Reads never call run().
      if (!/^\s*(?:select|pragma)\b/i.test(sql)) s.setReadBigInts(true);
      this.#stmts.set(sql, s);
    }
    return s;
  }
  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  close(): void {
    this.#stmts.clear();
    this.db.close();
  }

  // ---- mods -------------------------------------------------------------
  /** Inserts or refreshes mods. Returns how many rows actually changed. */
  putMods(mods: readonly ModRecord[]): number {
    mods = mods.filter(m => !restrictedProvider(m.provider) && !restrictedUid(m.uid));
    if (!mods.length) return 0;
    let changed = 0;
    this.tx(() => {
      const now = Date.now();
      for (const m of mods) {
        const { body, fetchedAt, ...rest } = m;
        let json = JSON.stringify(rest);
        const old = this.q("SELECT rid, json, body FROM mods WHERE uid=?").get(m.uid) as { rid: number; json: string; body: Uint8Array | null } | undefined;
        if (old && old.json !== json) {
          // Search hits carry less than detail pages. Null means "not said", so it never erases what is already known.
          const was = JSON.parse(old.json) as Omit<ModRecord, "body" | "fetchedAt">;
          const keep = { ...rest, extra: { ...was.extra, ...rest.extra } };
          for (const k of ["sourceUrl", "license", "createdAt", "author", "rating", "likes", "latestVersion"] as const) if (keep[k] === null && was[k] !== null) (keep as Record<string, unknown>)[k] = was[k];
          json = JSON.stringify(keep);
        }
        if (old && old.json === json && (!body || old.body)) {
          this.q("UPDATE mods SET seen_at=? WHERE rid=?").run(now, old.rid);
          continue;
        }
        changed++;
        const text = body ?? (old?.body ? gunzipSync(old.body).toString() : null);
        const blob = body ? gzipSync(body) : (old?.body ?? null);
        let rid: number;
        if (old) {
          rid = old.rid;
          this.q("UPDATE mods SET game=?,norm=?,updated=?,downloads=?,deprecated=?,json=?,body=?,body_at=CASE WHEN ? THEN ? ELSE body_at END,seen_at=? WHERE rid=?")
            .run(m.game, normName(m.name), m.updatedAt, m.downloads, m.deprecated ? 1 : 0, json, blob, body ? 1 : 0, now, now, rid);
          this.q("DELETE FROM mods_fts WHERE rowid=?").run(rid);
          this.q("DELETE FROM names_tri WHERE rowid=?").run(rid);
        } else {
          rid = Number(this.q("INSERT INTO mods(uid,provider,game,norm,updated,downloads,deprecated,json,body,body_at,seen_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
            .run(m.uid, m.provider, m.game, normName(m.name), m.updatedAt, m.downloads, m.deprecated ? 1 : 0, json, blob, body ? now : null, now).lastInsertRowid);
        }
        const split = splitName(m.name);
        this.q("INSERT INTO mods_fts(rowid,name,summary,tags,author,body) VALUES(?,?,?,?,?,?)").run(rid, split === m.name ? m.name : `${m.name} ${split}`, m.summary, m.tags.join(" "), m.author ?? "", text ?? "");
        this.q("INSERT INTO names_tri(rowid,name) VALUES(?,?)").run(rid, `${m.name} ${normName(m.name)}`);
      }
    });
    return changed;
  }
  #row(r: { json: string; body: Uint8Array | null; seen_at: number }): ModRecord {
    return { ...(JSON.parse(r.json) as ModRecord), body: r.body ? gunzipSync(r.body).toString() : null, fetchedAt: new Date(r.seen_at).toISOString() };
  }
  getMod(uid: string): ModRecord | null {
    if (restrictedUid(uid)) return null;
    const r = this.q("SELECT json, body, seen_at FROM mods WHERE provider NOT IN ('curseforge','modio') AND uid=?").get(uid) as never;
    return r ? this.#row(r) : null;
  }
  /** When a mod's long text was last fetched, or null. */
  bodyAge(uid: string): number | null {
    if (restrictedUid(uid)) return null;
    const r = this.q("SELECT body_at FROM mods WHERE provider NOT IN ('curseforge','modio') AND uid=?").get(uid) as { body_at: number | null } | undefined;
    return r?.body_at ? Date.now() - r.body_at : null;
  }
  /** Drops rows a full catalogue sync no longer contains. */
  prune(provider: ProviderId, game: string, seenBefore: number): number {
    if (provider && restrictedProvider(provider)) return 0;
    return this.tx(() => {
      const gone = this.q("SELECT rid FROM mods WHERE provider=? AND game=? AND seen_at<?").all(provider, game, seenBefore) as { rid: number }[];
      for (const { rid } of gone) {
        this.q("DELETE FROM mods_fts WHERE rowid=?").run(rid);
        this.q("DELETE FROM names_tri WHERE rowid=?").run(rid);
        this.q("DELETE FROM mods WHERE rid=?").run(rid);
      }
      return gone.length;
    });
  }
  count(provider?: ProviderId, game?: string | null): number {
    if (provider && restrictedProvider(provider)) return 0;
    if (!provider) return (this.q("SELECT count(*) n FROM mods WHERE provider NOT IN ('curseforge','modio')").get() as { n: number }).n;
    return (this.q("SELECT count(*) n FROM mods WHERE provider=? AND (? IS NULL OR game=?)").get(provider, game ?? null, game ?? null) as { n: number }).n;
  }
  /** BM25 search. `terms` are OR-ed; multi-word terms are matched as phrases. */
  searchText(terms: readonly string[], o: { game?: string | null; providers?: readonly ProviderId[]; limit?: number; all?: boolean }): ModRecord[] {
    const parts = terms.map((t) => words(t).join(" ")).filter(Boolean).map((t) => `"${t}"`);
    if (!parts.length) return [];
    const prov = o.providers?.length ? `AND m.provider IN (${o.providers.map((p) => `'${p}'`).join(",")})` : "";
    const rows = this.q(
      `SELECT m.json, m.body, m.seen_at FROM mods_fts f JOIN mods m ON m.rid=f.rowid
       WHERE m.provider NOT IN ('curseforge','modio') AND mods_fts MATCH ? AND (? IS NULL OR m.game=?) ${prov} ORDER BY bm25(mods_fts, 8, 4, 3, 1, 1) LIMIT ?`,
    ).all(parts.join(o.all ? " AND " : " OR "), o.game ?? null, o.game ?? null, o.limit ?? 200) as never[];
    return rows.map((r) => this.#row(r));
  }
  /** Fuzzy name lookup through a trigram index; survives typos that break word search. */
  searchName(name: string, o: { game?: string | null; limit?: number }): ModRecord[] {
    const n = normName(name);
    if (n.length < 3) return [];
    const tri = new Set<string>();
    for (let i = 0; i + 3 <= n.length; i++) tri.add(n.slice(i, i + 3));
    const rows = this.q(
      `SELECT m.json, m.body, m.seen_at FROM names_tri f JOIN mods m ON m.rid=f.rowid WHERE m.provider NOT IN ('curseforge','modio') AND names_tri MATCH ? AND (? IS NULL OR m.game=?) ORDER BY rank LIMIT ?`,
    ).all([...tri].map((t) => `"${t}"`).join(" OR "), o.game ?? null, o.game ?? null, o.limit ?? 60) as never[];
    return rows.map((r) => this.#row(r));
  }
  sameName(name: string, game: string | null): ModRecord[] {
    return (this.q("SELECT json, body, seen_at FROM mods WHERE provider NOT IN ('curseforge','modio') AND norm=? AND (? IS NULL OR game=?) LIMIT 30").all(normName(name), game, game) as never[]).map((r) => this.#row(r));
  }
  /** Mods whose name could shorten to these letters, most used first. The caller checks the actual words. */
  initials(letters: string, game: string, limit = 400): ModRecord[] {
    const l = normName(letters);
    if (!/^[a-z]{3,6}$/.test(l)) return [];
    return (this.q("SELECT json, body, seen_at FROM mods WHERE provider NOT IN ('curseforge','modio') AND game=? AND norm GLOB ? ORDER BY downloads DESC LIMIT ?").all(game, [...l].join("*") + "*", limit) as never[]).map((r) => this.#row(r));
  }
  /** True when an indexed mod uses this word. One is enough: rare words are usually names, not typos. */
  knownWord(word: string, atLeast = 1): boolean {
    const w = words(word).join(" ");
    return !!w && this.q("SELECT 1 FROM mods_fts f JOIN mods m ON m.rid=f.rowid WHERE m.provider NOT IN ('curseforge','modio') AND mods_fts MATCH ? LIMIT ?").all(`"${w}"`, atLeast).length >= atLeast;
  }
  /** Nearest word that several indexed mods use, spelled as they spell it, or null when the word is fine or hopeless. */
  correct(word: string): string | null {
    const w = stem(word.toLowerCase());
    if (w.length < 4 || /\d/.test(w)) return null;
    if (this.knownWord(word)) return null;
    const max = typoReach(w);
    let best: { t: string; d: number; doc: number } | null = null;
    // The first letter is almost always typed correctly and keeps this scan to one slice of the vocabulary.
    for (const r of this.q("SELECT term, doc FROM mods_vocab WHERE term>=? AND term<? AND doc>=3").iterate(w[0]!, w[0]! + "\uffff") as Iterable<{ term: string; doc: number }>) {
      const d = editDistance(w, r.term, max);
      if (d <= max && (!this.#legacyRestricted || this.knownWord(r.term)) && (!best || d < best.d || (d === best.d && r.doc > best.doc))) best = { t: r.term, d, doc: r.doc };
    }
    if (!best) return null;
    // The vocabulary holds stems ("surviv"); show and send a word somebody wrote.
    const near = new Map<string, number>();
    for (const r of this.q("SELECT m.json FROM mods_fts f JOIN mods m ON m.rid=f.rowid WHERE m.provider NOT IN ('curseforge','modio') AND mods_fts MATCH ? LIMIT 8").all(`"${best.t}"`) as { json: string }[]) {
      const m = JSON.parse(r.json) as ModRecord;
      for (const x of words(`${m.name} ${m.summary}`)) if (!near.has(x)) near.set(x, editDistance(word.toLowerCase(), x, max));
    }
    const [spelled] = [...near].filter(([, d]) => d <= max).sort((a, b) => a[1] - b[1]);
    return spelled?.[0] ?? null;
  }

  // ---- versions, cache, kv, packs ----------------------------------------
  putVersions(uid: string, v: VersionRecord[]): void {
    if (restrictedUid(uid)) return;
    this.q("INSERT OR REPLACE INTO versions(uid,data,fetched) VALUES(?,?,?)").run(uid, gzipSync(JSON.stringify(v)), Date.now());
  }
  getVersions(uid: string, maxAge = Infinity): VersionRecord[] | null {
    if (restrictedUid(uid)) return null;
    const r = this.q("SELECT data, fetched FROM versions WHERE uid=?").get(uid) as { data: Uint8Array; fetched: number } | undefined;
    return r && Date.now() - r.fetched <= maxAge ? (JSON.parse(gunzipSync(r.data).toString()) as VersionRecord[]) : null;
  }
  cacheGet(key: string): { etag: string | null; body: string; fetched: number; expires: number } | null {
    if (noPersistKey(key)) return null;
    const r = this.q("SELECT etag, body, fetched, expires FROM http_cache WHERE key=?").get(key) as { etag: string | null; body: Uint8Array; fetched: number; expires: number } | undefined;
    return r ? { ...r, body: gunzipSync(r.body).toString() } : null;
  }
  cachePut(key: string, etag: string | null, body: string, ttl: number): void {
    if (noPersistKey(key)) return;
    const now = Date.now();
    this.q("INSERT OR REPLACE INTO http_cache(key,etag,body,fetched,expires) VALUES(?,?,?,?,?)").run(key, etag, gzipSync(body, { level: 4 }), now, now + ttl);
  }
  cacheDelete(key: string): void {
    if (!noPersistKey(key)) this.q("DELETE FROM http_cache WHERE key=?").run(key);
  }
  cacheTouch(key: string, ttl: number): void {
    if (noPersistKey(key)) return;
    this.q("UPDATE http_cache SET expires=? WHERE key=?").run(Date.now() + ttl, key);
  }
  /** Removes responses that expired long enough ago to be useless even as a fallback. */
  cacheTrim(keepStaleMs = 14 * 864e5): void {
    this.q("DELETE FROM http_cache WHERE expires<?").run(Date.now() - keepStaleMs);
  }
  kv<T>(k: string): T | null {
    const r = this.q("SELECT v FROM kv WHERE k=?").get(k) as { v: string } | undefined;
    return r ? (JSON.parse(r.v) as T) : null;
  }
  setKv(k: string, v: unknown): void {
    this.q("INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)").run(k, JSON.stringify(v));
  }
}

/** How many letters may differ before two words are different words rather than one misspelt. */
export const typoReach = (w: string): number => (w.length >= 8 ? 2 : 1);

let shared: Store | null = null;
export const store = (): Store => (shared ??= new Store());
export function useStore(s: Store | null): void {
  shared = s;
}
