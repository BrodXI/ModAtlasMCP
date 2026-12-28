import { createGunzip, gunzipSync } from "node:zlib";
import { Readable } from "node:stream";
import type { ModRecord, VersionRecord, Dependency } from "../types.ts";
import { ProviderError } from "../types.ts";
import { store } from "../db.ts";
import type { GameDef } from "../games.ts";
import { getJson, getText, qs, rawFetch } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { log } from "../util/log.ts";
import { compareVersions } from "../util/version.ts";
import { iso, record, repoLink, type Provider } from "./base.ts";

const BASE = "https://thunderstore.io";
const FRESH = 6 * 3600_000;
const KEEP_VERSIONS = 12;

interface RawVersion { full_name: string; version_number: string; description: string; dependencies: string[]; download_url: string; downloads: number; date_created: string; website_url: string; file_size: number; is_active: boolean }
interface RawPackage { name: string; full_name: string; owner: string; package_url: string; date_created: string; date_updated: string; rating_score: number; is_deprecated: boolean; has_nsfw_content: boolean; categories: string[]; versions: RawVersion[] }
interface Listing { name: string; namespace: string; description: string; categories: { name: string }[]; download_count: number; rating_count: number; last_updated: string; datetime_created: string; is_deprecated: boolean; is_nsfw: boolean; size: number }

/** "Team-Package-1.2.3" -> parts. Package names cannot contain hyphens, so the split is unambiguous. */
export function parseDependency(s: string): { team: string; name: string; version: string | null } | null {
  const m = /^([^\s]+)-([^-\s]+)-(\d+\.\d+\.\d+)$/.exec(s) ?? /^([^\s]+)-([^-\s]+)$/.exec(s);
  return m ? { team: m[1]!, name: m[2]!, version: m[3] ?? null } : null;
}
const toDeps = (list: string[], community: string): Dependency[] =>
  list.flatMap((d) => {
    const p = parseDependency(d);
    return p ? [{ uid: `thunderstore:${community}/${p.team}-${p.name}`, name: `${p.team}-${p.name}`, kind: "required" as const, range: p.version ? `>=${p.version}` : null }] : [];
  });
const toVersion = (v: RawVersion, community: string): VersionRecord => ({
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

/**
 * Yields each element of a top-level JSON array as raw bytes without holding the document in memory.
 * A Lethal Company index chunk is ~1 MB on the wire and ~13 MB decompressed; this keeps one package at a time.
 */
export async function* jsonArrayItems(src: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  let depth = 0, inStr = false, esc = false, start = -1;
  let held: Buffer[] = [];
  for await (const c of src) {
    const b = Buffer.from(c.buffer, c.byteOffset, c.byteLength);
    let from = start >= 0 ? 0 : -1;
    for (let i = 0; i < b.length; i++) {
      const ch = b[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (ch === 92) esc = true;
        else if (ch === 34) inStr = false;
        else {
          // Skip ahead to the next quote; string bodies are most of the document.
          const q = b.indexOf(34, i), s = b.indexOf(92, i);
          const n = q < 0 ? s : s < 0 ? q : Math.min(q, s);
          if (n < 0) break;
          i = n - 1;
        }
        continue;
      }
      if (ch === 34) inStr = true;
      else if (ch === 123 || ch === 91) {
        if (ch === 123 && depth === 1) { start = i; from = i; }
        depth++;
      } else if (ch === 125 || ch === 93) {
        depth--;
        if (depth === 1 && ch === 125) {
          held.push(b.subarray(from, i + 1));
          yield Buffer.concat(held).toString("utf8");
          held = [];
          start = -1;
          from = -1;
        }
      }
    }
    if (start >= 0) held.push(Buffer.from(b.subarray(from)));
  }
  if (depth !== 0) throw new ProviderError("bad_response", "truncated JSON array");
}

const syncing = new Map<string, Promise<{ added: number; total: number; skipped: boolean }>>();
type SyncState = { at: number; chunks: string[]; total: number };
const stateKey = (c: string): string => `ts-sync:${c}`;

async function doSync(game: GameDef, ctx: Parameters<NonNullable<Provider["sync"]>>[1]): Promise<{ added: number; total: number; skipped: boolean }> {
  const community = game.ids.thunderstore!;
  const db = store();
  const prev = db.kv<SyncState>(stateKey(community));
  if (!ctx.force && prev && Date.now() - prev.at < FRESH) return { added: 0, total: prev.total, skipped: true };
  const res = await rawFetch(`${BASE}/c/${community}/api/v1/package-listing-index/`, { timeout: 30_000, ...ctx });
  let raw = Buffer.from(await res.arrayBuffer());
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  const chunks = JSON.parse(raw.toString("utf8")) as string[];
  const started = Date.now();
  // Chunk URLs are content hashes: an unchanged set means an unchanged catalogue.
  if (prev && prev.chunks.length === chunks.length && chunks.every((c) => prev.chunks.includes(c))) {
    db.setKv(stateKey(community), { ...prev, at: started });
    return { added: 0, total: prev.total, skipped: true };
  }
  let added = 0, total = 0, done = 0;
  const seen = db.q("SELECT updated, downloads, deprecated FROM mods WHERE uid=?");
  for (const url of chunks) {
    ctx.signal?.throwIfAborted();
    const r = await rawFetch(url, { timeout: 120_000, ...(ctx.signal ? { signal: ctx.signal } : {}) });
    const body = Readable.fromWeb(r.body as never);
    const first = (await body[Symbol.asyncIterator]().next()).value as Buffer | undefined;
    if (!first) throw new ProviderError("bad_response", "empty catalogue chunk");
    async function* bytes(): AsyncGenerator<Uint8Array> { yield first!; yield* body as AsyncIterable<Uint8Array>; }
    const src: AsyncIterable<Uint8Array> = first[0] === 0x1f && first[1] === 0x8b ? Readable.from(bytes()).pipe(createGunzip()) : bytes();
    let batch: RawPackage[] = [];
    const flush = (): void => {
      if (!batch.length) return;
      db.tx(() => {
        const fresh: ModRecord[] = [];
        for (const p of batch) {
          const m = fromPackage(p, community, game.key);
          const old = seen.get(m.uid) as { updated: string; downloads: number; deprecated: number } | undefined;
          // Download counts tick constantly; re-indexing text for a few extra downloads would waste a full write.
          if (old && old.updated === m.updatedAt && old.deprecated === (m.deprecated ? 1 : 0) && Math.abs((m.downloads ?? 0) - old.downloads) <= old.downloads * 0.1 + 50) {
            db.q("UPDATE mods SET seen_at=? WHERE uid=?").run(Date.now(), m.uid);
            continue;
          }
          fresh.push(m);
          if (!old || old.updated !== m.updatedAt) db.putVersions(m.uid, p.versions.slice(0, KEEP_VERSIONS).map((v) => toVersion(v, community)));
        }
        added += db.putMods(fresh);
      });
      batch = [];
    };
    for await (const item of jsonArrayItems(src)) {
      total++;
      batch.push(JSON.parse(item) as RawPackage);
      if (batch.length >= 100) { flush(); await new Promise((f) => setImmediate(f)); }
    }
    flush();
    ctx.onProgress?.(++done, chunks.length, `${total} packages`);
  }
  if (total > 0) db.prune("thunderstore", game.key, started);
  db.setKv(stateKey(community), { at: started, chunks, total } satisfies SyncState);
  return { added, total, skipped: false };
}

const split = (id: string): { community: string; team: string; name: string } => {
  const m = /^([^/]+)\/(.+)-([^-]+)$/.exec(id);
  if (!m) throw new ProviderError("not_found", `"${id}" is not a Thunderstore id; expected community/Team-Package`);
  return { community: m[1]!, team: m[2]!, name: m[3]! };
};
const sync: NonNullable<Provider["sync"]> = (game, ctx) => {
  const k = game.ids.thunderstore!;
  const running = syncing.get(k);
  if (running) return running;
  const p = doSync(game, ctx).finally(() => syncing.delete(k));
  syncing.set(k, p);
  return p;
};
export function syncState(community: string): { at: number; total: number } | null {
  return store().kv<SyncState>(stateKey(community));
}

export const thunderstore: Provider = {
  id: "thunderstore", label: "Thunderstore", auth: "none", credential: null, indexed: true,
  coverage: "Complete. Each community's catalogue is synced into the local index, then searched offline; READMEs are fetched on demand.",
  sync,
  async search(q, game, ctx) {
    const community = game.ids.thunderstore!;
    const st = syncState(community);
    if (!st || Date.now() - st.at > FRESH) void sync(game, {}).catch((e: Error) => log("warn", "thunderstore background sync failed", e.message));
    // With an index the discovery layer searches SQLite directly; the live endpoint only bridges the first sync.
    if (st) return [];
    const r = await getJson<{ results: Listing[] }>(`${BASE}/api/cyberstorm/listing/${community}/?${qs({ q: q.text, ordering: q.sort === "updated" ? "last-updated" : "most-downloaded", page: q.page ?? 1 })}`, { ttl: 1800_000, ...ctx });
    return r.results.slice(0, q.limit).map((x) => record({
      provider: "thunderstore", id: `${community}/${x.namespace}-${x.name}`, game: game.key, name: x.name.replace(/_/g, " "), author: x.namespace, summary: x.description,
      url: `${BASE}/c/${community}/p/${x.namespace}/${x.name}/`, tags: x.categories.map((c) => c.name), downloads: x.download_count, likes: x.rating_count,
      createdAt: iso(x.datetime_created), updatedAt: iso(x.last_updated), deprecated: x.is_deprecated, nsfw: x.is_nsfw, size: x.size,
    }));
  },
  async get(id, ctx) {
    const { community, team, name } = split(id);
    const base = store().getMod(`thunderstore:${id}`);
    type Detail = Listing & { latest_version_number: string; website_url: string; package_created: string; version_created: string; dependant_count: number; version_count: number; dependency_count: number };
    const d = await getJson<Detail>(`${BASE}/api/cyberstorm/listing/${community}/${team}/${name}/`, { ttl: 6 * 3600_000, ...ctx });
    const md = await getJson<{ markdown: string | null }>(`${BASE}/api/experimental/package/${team}/${name}/${d.latest_version_number}/readme/`, { ttl: 7 * 864e5, ...ctx }).catch(() => null);
    const body = plain(md?.markdown ?? "", 60_000);
    return {
      ...record({
        provider: "thunderstore", id, game: base?.game ?? null, name: name.replace(/_/g, " "), author: team, summary: d.description, body,
        url: `${BASE}/c/${community}/p/${team}/${name}/`, sourceUrl: repoLink(d.website_url) ?? repoLink(md?.markdown), tags: d.categories.map((c) => c.name),
        downloads: d.download_count, likes: d.rating_count, createdAt: iso(d.package_created), updatedAt: iso(d.version_created), latestVersion: d.latest_version_number,
        deprecated: d.is_deprecated, nsfw: d.is_nsfw, size: d.size, dependants: d.dependant_count,
        extra: { versionCount: d.version_count, depCount: d.dependency_count, website: d.website_url || undefined },
      }, d.dependency_count),
    };
  },
  async versions(id, ctx) {
    const cached = store().getVersions(`thunderstore:${id}`);
    const st = syncState(split(id).community);
    if (cached && st && Date.now() - st.at < 24 * 3600_000) return cached;
    const { community, team, name } = split(id);
    // The experimental endpoint returns only the newest version; that is enough to plan with until a sync fills in history.
    const p = await getJson<{ latest: RawVersion }>(`${BASE}/api/experimental/package/${team}/${name}/`, { ttl: 3600_000, ...ctx }).catch((e: unknown) => { if (cached) return null; throw e; });
    if (!p) return cached!;
    const latest = toVersion(p.latest, community);
    const merged = [latest, ...(cached ?? []).filter((v) => v.version !== latest.version)].sort((a, b) => compareVersions(b.version, a.version));
    store().putVersions(`thunderstore:${id}`, merged);
    return merged;
  },
  async changelog(id, ctx) {
    const { team, name } = split(id);
    const v = (await this.versions(id, ctx))[0];
    if (!v) return null;
    const r = await getText(`${BASE}/api/experimental/package/${team}/${name}/${v.version}/changelog/`, { ttl: 7 * 864e5, ...ctx }).catch(() => null);
    return r ? plain((JSON.parse(r.text) as { markdown: string | null }).markdown, 30_000) || null : null;
  },
};
