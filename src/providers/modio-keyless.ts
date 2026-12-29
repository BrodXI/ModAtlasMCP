import { store, type Store } from "../db.ts";
import type { GameDef } from "../games.ts";
import { ProviderError, type ProviderQuery, type ModRecord, type VersionRecord } from "../types.ts";
import { words, splitName, editDistance, plain } from "../util/text.ts";
import { record } from "./base.ts";

const normalize = (text: string): string => words(splitName(text)).join(" ");
const DAY = 86400000, RETAIN = 7 * DAY;
const numericId = /^[1-9]\d{0,15}\/[1-9]\d{0,15}$/;
const ready = new WeakSet<Store>();
function db() {
  const s = store();
  if (!ready.has(s)) {
    s.db.exec(`CREATE TABLE IF NOT EXISTS modio_public_history_v1 (
      id TEXT PRIMARY KEY, game TEXT NOT NULL, game_slug TEXT NOT NULL, mod_slug TEXT NOT NULL, seen INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS modio_public_game ON modio_public_history_v1(game,seen);
      CREATE INDEX IF NOT EXISTS modio_public_url ON modio_public_history_v1(game_slug,mod_slug);
      CREATE INDEX IF NOT EXISTS modio_public_seen ON modio_public_history_v1(seen);`);
    ready.add(s);
  }
  return s;
}
/** URL identity is a navigation hint, not proof of existence, visibility, numerical ID or compatibility. */
export function parseModioProjectUrl(input: string): {gameSlug: string; modSlug: string; url: string} | null {
  if (typeof input !== "string" || input.length > 2048) return null;
  let u: URL;
  try { u = new URL(input); } catch { return null; }
  if (u.protocol !== "https:" || !["mod.io", "www.mod.io"].includes(u.hostname) || u.username || u.password || u.port || /[\\\r\n]/.test(input)) return null;
  const match = /^\/g\/([a-z0-9_-]{1,128})\/m\/([a-z0-9_-]{1,128})\/?$/i.exec(u.pathname);
  return match ? { gameSlug: match[1]!.toLowerCase(), modSlug: match[2]!.toLowerCase(),
    url: "https://mod.io/g/" + match[1]!.toLowerCase() + "/m/" + match[2]!.toLowerCase() } : null;
}
/** Only explicitly public, accepted mods from an open, accepted game may enter this separate table.
 * Callers must check raw publication flags on the response. Never seed from the generic mod cache, files, or comments.
 */
export function rememberPublicModio(records: readonly ModRecord[]): void {
  const s = db(), observed = Date.now();
  s.tx(() => {
    for (const r of records) {
      if (r.provider !== "modio" || r.extra.modioPublic !== true || r.extra.discoveryCoverage || !numericId.test(r.id)) continue;
      const link = parseModioProjectUrl(r.url);
      if (!link) continue;
      const game = r.game || link.gameSlug;
      const summary = record({
        provider: "modio", id: r.id, game, name: r.name, summary: r.summary, url: link.url, author: r.author ? plain(r.author, 120) : null,
        tags: r.tags.slice(0, 32).map(t => plain(t, 64)), kind: r.kind, nsfw: r.nsfw, deprecated: r.deprecated,
        downloads: r.downloads, updatedAt: r.updatedAt, createdAt: r.createdAt, fetchedAt: new Date(observed).toISOString(),
      });
      s.q(`INSERT INTO modio_public_history_v1(id,game,game_slug,mod_slug,seen,data) VALUES(?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET game=excluded.game,game_slug=excluded.game_slug,mod_slug=excluded.mod_slug,seen=excluded.seen,data=excluded.data`)
        .run(r.id, game, link.gameSlug, link.modSlug, observed, JSON.stringify(summary));
    }
    s.q("DELETE FROM modio_public_history_v1 WHERE seen<?").run(observed-RETAIN);
    s.q("DELETE FROM modio_public_history_v1 WHERE id IN (SELECT id FROM modio_public_history_v1 ORDER BY seen DESC,id LIMIT -1 OFFSET 1000)").run();
  });
}
export function forgetPublicModio(idOrUrl: string): void {
  const id = idOrUrl.replace(/^modio:/, "");
  if (numericId.test(id)) { db().q("DELETE FROM modio_public_history_v1 WHERE id=?").run(id); return; }
  const link = parseModioProjectUrl(idOrUrl);
  if (link) db().q("DELETE FROM modio_public_history_v1 WHERE game_slug=? AND mod_slug=?").run(link.gameSlug, link.modSlug);
}
/** Forget a previously observed game when an authoritative provider response indicates it is now restricted. */
export function forgetPublicModioGame(gameIdOrSlug: number | string): void {
  const k = String(gameIdOrSlug).toLowerCase();
  if (/^[1-9]\d{0,15}$/.test(k)) db().q("DELETE FROM modio_public_history_v1 WHERE id LIKE ?").run(k + "/%");
  else if (/^[a-z0-9_-]{1,128}$/.test(k)) db().q("DELETE FROM modio_public_history_v1 WHERE game_slug=?").run(k);
}
export function clearModioPublicHistory(): void { db().q("DELETE FROM modio_public_history_v1").run(); }

interface Row { seen: number; data: string }
function partial(row: Row): ModRecord {
  const r = JSON.parse(row.data) as ModRecord;
  return {...r, extra: { discoveryCoverage: Date.now()-row.seen >= DAY ? "stale" : "partial",
    discoverySource: "modio-local-public", sourceObservedAt: new Date(row.seen).toISOString(),
    discoveryNote: "Previously observed public mod.io summary; current availability, files and compatibility have not been revalidated." }};
}
function incomplete(): never {
  throw new ProviderError("auth", "No matching entry in this device's recent public mod.io history. The live catalogue needs a read-only API key or token.");
}
export function keylessModioGet(idOrUrl: string): ModRecord {
  const s=db(), cutoff=Date.now()-RETAIN;
  const u=parseModioProjectUrl(idOrUrl);
  const rows = u ? s.q("SELECT seen,data FROM modio_public_history_v1 WHERE game_slug=? AND mod_slug=? AND seen>=? ORDER BY seen DESC LIMIT 2").all(u.gameSlug,u.modSlug,cutoff) :
    numericId.test(idOrUrl.replace(/^modio:/,"")) ? s.q("SELECT seen,data FROM modio_public_history_v1 WHERE id=? AND seen>=?").all(idOrUrl.replace(/^modio:/,""),cutoff) : [];
  if (rows.length !== 1) incomplete(); // a reassigned slug must not silently resolve to an older project
  return partial(rows[0] as unknown as Row);
}
export function keylessModioVersions(_id: string): VersionRecord[] {
  throw new ProviderError("auth", "The local mod.io history contains public summaries only. File versions, downloads and dependencies require a live read credential.");
}
export function keylessModioSearch(q: ProviderQuery, game: GameDef): ModRecord[] {
  const fields = new Set(["text", "tags", "sort", "page", "limit", "gameVersion", "loader"]);
  if (Object.entries(q).some(([key, value]) => !fields.has(key) && value !== undefined && value !== null) ||
    (q.sort !== undefined && !["relevance","downloads","updated"].includes(q.sort)))
    throw new ProviderError("unsupported", "This filter or sort needs live mod.io access; it cannot be verified from local summaries.");
  if (q.gameVersion || q.loader) throw new ProviderError("unsupported", "Local mod.io summaries cannot verify version or loader filters; configure live access.");
  const input=normalize(q.text.slice(0,512)), words=input.split(" ").filter(Boolean).slice(0,16);
  const reqTags=(q.tags??[]).map(normalize);
  let rows = db().q("SELECT seen,data FROM modio_public_history_v1 WHERE (game=? OR game_slug=?) AND seen>=? ORDER BY seen DESC,id LIMIT 1000")
    .all(game.key, game.ids.modio ?? game.key, Date.now()-RETAIN).map(r=>partial(r as unknown as Row));
  const link = parseModioProjectUrl(q.text);
  if(link) rows = rows.filter(r=>r.url === link.url);
  function score(r: ModRecord): number {
    if (!reqTags.every(t=>r.tags.some(tag=>normalize(tag)===t))) return -1;
    if (!words.length || link) return 0;
    const name=normalize(r.name), names=name.split(" "), meta=normalize(r.tags.join(" ")+" "+r.summary+" "+(r.author??""));
    let result=name===input ? 100 : name.includes(input)?15:0;
    for(const w of words) {
      if(name.includes(w)) result+=6;
      else if(meta.includes(w)) result+=2;
      else if(w.length>=4 && names.some(n=>n.length>=4 && editDistance(n,w,1)===1)) result+=1;
      else return -1;
    }
    return result;
  }
  const limit=Math.min(100,Math.max(1,q.limit)), offset=(Math.max(1,q.page??1)-1)*limit;
  const hits=rows.map(r=>({r,points:score(r)})).filter(x=>x.points>=0)
    .sort((a,b)=>(q.sort==="downloads"?(b.r.downloads??0)-(a.r.downloads??0):q.sort==="updated"?(b.r.updatedAt??"").localeCompare(a.r.updatedAt??""):b.points-a.points) || a.r.name.localeCompare(b.r.name))
    .slice(offset,offset+limit).map(x=>x.r);
  return hits.length ? hits : incomplete();
}
