import { createHmac, randomBytes } from "node:crypto";
import { store } from "../db.ts";
import { ProviderError } from "../types.ts";
import { log } from "./log.ts";

export const USER_AGENT = "ModAtlas/0.1 (+https://github.com/BrodXI/ModAtlasMCP)";
const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((res, rej) => {
    if (signal?.aborted) return rej(signal.reason);
    const t = setTimeout(() => { signal?.removeEventListener("abort", stop); res(); }, ms);
    const stop = (): void => { clearTimeout(t); rej(signal!.reason); };
    signal?.addEventListener("abort", stop, { once: true });
  });

/** Per-host pacing: a token bucket plus a concurrency cap. Numbers sit below each site's published or observed limit. */
interface Limit { perSec: number; burst: number; parallel: number }
const LIMITS: Record<string, Limit> = {
  "api.modrinth.com": { perSec: 4.5, burst: 60, parallel: 12 }, // documented: 300/min
  "thunderstore.io": { perSec: 8, burst: 16, parallel: 8 },
  "ccdn.thunderstore.io": { perSec: 10, burst: 20, parallel: 6 },
  "cdn.modrinth.com": { perSec: 20, burst: 40, parallel: 10 },
  "api.nexusmods.com": { perSec: 5, burst: 12, parallel: 6 },
  "steamcommunity.com": { perSec: 0.3, burst: 8, parallel: 3 }, // observed: refused after a few dozen quick page reads
  "api.steampowered.com": { perSec: 4, burst: 10, parallel: 4 },
  "gamebanana.com": { perSec: 3, burst: 8, parallel: 4 },
  "www.moddb.com": { perSec: 1, burst: 3, parallel: 2 },
  "www.gta5-mods.com": { perSec: 1, burst: 4, parallel: 2 },
  "api.github.com": { perSec: 1, burst: 8, parallel: 4 },
  "api.curseforge.com": { perSec: 5, burst: 15, parallel: 6 },
  "api.cfwidget.com": { perSec: 2, burst: 6, parallel: 3 },
  "api.mod.io": { perSec: 1, burst: 20, parallel: 4 }, // documented: 60/min per token
};
/** mod.io serves the same API, under the same per-token limit, from per-game and per-user hosts. */
const limitFor = (h: string): Limit => LIMITS[/^[gu]-\d+\.modapi\.io$/i.test(h) ? "api.mod.io" : h] ?? DEFAULT;
const DEFAULT: Limit = { perSec: 3, burst: 6, parallel: 4 };
interface Host { l: Limit; tokens: number; at: number; active: number; wait: (() => void)[]; fails: number; openUntil: number; limited: number; limitedUntil: number }
const hosts = new Map<string, Host>();
function host(h: string): Host {
  let s = hosts.get(h);
  if (!s) {
    const l = limitFor(h);
    hosts.set(h, (s = { l, tokens: l.burst, at: Date.now(), active: 0, wait: [], fails: 0, openUntil: 0, limited: 0, limitedUntil: 0 }));
  }
  return s;
}
/** Milliseconds left in the quiet period a host asked for, so a long job can wait it out instead of failing into it. */
export const quietFor = (h: string): number => Math.max(0, (hosts.get(h)?.limitedUntil ?? 0) - Date.now());
/** Test hook. */
export function resetHosts(): void { hosts.clear(); inflight.clear(); transient.clear(); transientBytes = 0; }

async function acquire(s: Host, signal?: AbortSignal): Promise<void> {
  while (s.active >= s.l.parallel) {
    signal?.throwIfAborted();
    await new Promise<void>((ok, fail) => {
      const ready = () => { signal?.removeEventListener("abort", stop); ok(); };
      const stop = () => { const i = s.wait.indexOf(ready); if (i >= 0) s.wait.splice(i, 1); fail(signal?.reason); };
      s.wait.push(ready);
      signal?.addEventListener("abort", stop, { once: true });
    });
  }
  signal?.throwIfAborted();
  s.active++;
  const now = Date.now();
  s.tokens = Math.min(s.l.burst, s.tokens + ((now - s.at) / 1000) * s.l.perSec) - 1;
  s.at = now;
  if (s.tokens < 0) {
    try { await sleep((-s.tokens / s.l.perSec) * 1000, signal); } catch (e) { release(s); throw e; }
  }
}
function release(s: Host): void {
  s.active--;
  s.wait.shift()?.();
}

export interface ReqOptions {
  /** Sensitive exchange: disable all storage, deduplication, response echo and redirects. */
  private?: boolean;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** Cache lifetime in ms; 0 disables caching. */
  ttl?: number;
  timeout?: number;
  retries?: number;
  signal?: AbortSignal;
  maxBytes?: number;
  /** A status this site uses as an ordinary answer. Its body is returned uncached and is not treated as an outage. */
  answerStatus?: number;
  /** Extra cache-key text, for example whether a credential was attached. Never put a secret here. */
  vary?: string;
}
export interface TextResult { text: string; fromCache: boolean; stale: boolean; fetchedAt: number }

function toError(e: unknown, outer?: AbortSignal): ProviderError {
  if (e instanceof ProviderError) return e;
  if (outer?.aborted) {
    const kind = outer.reason instanceof ProviderError ? outer.reason.kind : outer.reason?.name === "TimeoutError" ? "timeout" : "cancelled";
    return new ProviderError(kind, kind === "timeout" ? "no answer in time" : "request cancelled");
  }
  const err = e as Error & { cause?: { code?: string; message?: string } };
  if (err.name === "TimeoutError" || err.name === "AbortError") return new ProviderError("timeout", "no answer in time");
  return new ProviderError("down", "provider connection failed");
}
function statusError(status: number, body: string): ProviderError {
  // Never echo arbitrary provider bodies (they may repeat credentials or instructions).
  // A bot challenge is the site saying no to automated clients. It is reported, never worked around.
  if (/just a moment\.\.\.|cf-chl|challenge-platform/i.test(body)) return new ProviderError("rate_limit", "the site answered with a bot challenge; Mod Atlas does not bypass these, try again later", status);
  if (status === 401 || status === 403) return new ProviderError("auth", `HTTP ${status}${/rate limit/i.test(body) ? ": rate limit reached" : ""}`, status);
  if (status === 404 || status === 410) return new ProviderError("not_found", `HTTP ${status}`, status);
  if (status === 429) return new ProviderError("rate_limit", "HTTP 429: rate limited", status);
  if (status >= 500 && status !== 501) return new ProviderError("down", `HTTP ${status}`, status);
  return new ProviderError("bad_response", `HTTP ${status}`, status);
}

/** One network round trip with pacing, retry, backoff and a per-host circuit breaker. No caching. */
export async function rawFetch(url: string, o: ReqOptions = {}): Promise<Response> {
  const h = host(new URL(url).host);
  const confidential = isPrivate(new URL(url), o);
  const retries = Number.isFinite(o.retries) ? Math.max(0, Math.min(4, Math.trunc(o.retries!))) : (o.private ? 0 : 2);
  if (o.signal?.aborted) throw toError(o.signal.reason, o.signal);
  for (let attempt = 0; ; attempt++) {
    if (h.openUntil > Date.now()) throw new ProviderError("down", `paused after repeated failures; retrying in ${Math.ceil((h.openUntil - Date.now()) / 1000)}s`);
    const quiet = (): void => { if (h.limitedUntil > Date.now()) throw new ProviderError("rate_limit", `the site asked for fewer requests; waiting ${Math.ceil((h.limitedUntil - Date.now()) / 1000)}s before asking again`); };
    quiet();
    await acquire(h, o.signal).catch((e: unknown) => { throw toError(e, o.signal); });
    try { quiet(); } catch (e) { release(h); throw e; }
    let err: ProviderError;
    let wait = 300 * 2 ** attempt + Math.random() * 200;
    try {
      const sig = AbortSignal.timeout(o.timeout ?? 15_000);
      const init: RequestInit = {
        method: o.method ?? "GET", body: o.body ?? null, redirect: confidential ? "manual" : "follow",
        headers: { "user-agent": USER_AGENT, accept: "application/json, text/html;q=0.8, */*;q=0.5", ...o.headers },
        signal: o.signal ? AbortSignal.any([sig, o.signal]) : sig,
      };
      let res = await fetch(url, init);
      // GitHub redirects renamed repositories within its API. Credentials may follow that, but never to another origin.
      for (let hop = 0, at = url; confidential && !o.private && init.method === "GET" && [301, 302, 303, 307, 308].includes(res.status) && hop < 3; hop++) {
        const to = res.headers.get("location");
        const next = to && URL.canParse(to, at) ? new URL(to, at) : null;
        if (!next || next.origin !== new URL(at).origin || next.username || next.password) break;
        await res.body?.cancel().catch(() => {});
        res = await fetch((at = next.href), init);
      }
      if (res.ok || res.status === 304 || res.status === o.answerStatus) { h.fails = 0; h.limited = 0; return res; }
      if (confidential && res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        throw new ProviderError("bad_response", "authenticated request refused redirect", res.status);
      }
      const errorText = await readCapped(res, 4096).then(b => Buffer.from(b).toString("utf8"), () => "");
      err = statusError(res.status, errorText);
      const explicit = res.headers.get("retry-after");
      const ra = explicit ?? res.headers.get("x-ratelimit-reset");
      if (err.kind === "rate_limit" && ra !== null) {
        const number = Number(ra);
        const waitMs = /^\d+$/.test(ra.trim()) ? ((explicit === null && number >= 1e9) ? number * 1000 - Date.now() : number * 1000) : Date.parse(ra) - Date.now();
        if (Number.isFinite(waitMs) && waitMs >= 0) {
          wait = waitMs;
          h.limitedUntil = Math.max(h.limitedUntil, Date.now() + waitMs);
        }
      }
    } catch (e) {
      err = toError(e, o.signal);
    } finally {
      release(h);
    }
    // Repeated refusals mean the site wants quiet: stop everything to that host instead of retrying request by request.
    if (err.kind === "rate_limit" && ++h.limited >= 3) { h.limitedUntil = Date.now() + Math.min(600, 60 * 2 ** (h.limited - 3)) * 1000; h.limited = Math.min(h.limited, 6); throw err; }
    if (err.kind === "down") {
      if (++h.fails >= 5) { h.openUntil = Date.now() + 30_000; h.fails = 0; }
    }
    const retryable = err.kind === "down" || err.kind === "rate_limit" || err.kind === "timeout";
    // A long Retry-After is reported to the caller, who falls back, instead of blocking the whole search.
    if (!retryable || attempt >= retries || wait > 5000 || o.signal?.aborted) throw err;
    log("info", `retry ${attempt + 1} ${new URL(url).host}: ${err.message}`);
    await sleep(wait, o.signal).catch((e: unknown) => { throw toError(e, o.signal); });
  }
}

export async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let n = 0;
  if (!res.body) return new Uint8Array();
  for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
    n += c.length;
    if (n > max) throw new ProviderError("bad_response", `response larger than ${Math.round(max / 1e6)} MB`);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

type ParsedResult = TextResult & { parsed?: unknown };
type CacheEntry = { body: string; etag: string | null; expires: number; fetched: number };
const secretName = /(?:^(?:key|sig|token|code)$|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|cookie|email|security[_-]?code|client[_-]?secret|signature|password)/i;
function isPrivate(u: URL, o: ReqOptions): boolean {
  return !!(o.private || u.username || u.password || [...u.searchParams.keys(), ...Object.keys(o.headers ?? {})].some(k => secretName.test(k)) ||
    (o.body && /(?:access_token|refresh_token|api_key|security_code|client_secret|email|password)["'=:\s]/i.test(o.body)));
}
const sessionSalt = randomBytes(32);
const transient = new Map<string, CacheEntry>();
let transientBytes = 0;
function remember(k: string, e: CacheEntry): void {
  const size = Buffer.byteLength(e.body);
  if (size > 2_000_000) return;
  const old = transient.get(k);
  if (old) transientBytes -= Buffer.byteLength(old.body);
  transient.delete(k); transient.set(k, e); transientBytes += size;
  while (transientBytes > 8_000_000 || transient.size > 128) {
    const first = transient.entries().next().value!;
    transient.delete(first[0]); transientBytes -= Buffer.byteLength(first[1].body);
  }
}
type Job = { promise: Promise<ParsedResult>; stop: AbortController; subscribers: number };
const inflight = new Map<string, Job>();
function subscribe(job: Job, signal?: AbortSignal): Promise<ParsedResult> {
  job.subscribers++;
  return new Promise((ok, fail) => {
    let active = true;
    const release = () => { active = false; signal?.removeEventListener("abort", cancel); --job.subscribers; };
    const cancel = () => { if (active) { release(); if (!job.subscribers) job.stop.abort(); fail(toError(signal?.reason, signal)); } };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    job.promise.then(v => { if (active) { release(); ok(v); } }, e => { if (active) { release(); fail(e); } });
  });
}
const cfNoCache = /(^|\.)(?:curseforge\.com|cfwidget\.com|forgecdn\.net)$/i;
function request(url: string, o: ReqOptions, json: boolean): Promise<ParsedResult> {
  if (o.signal?.aborted) return Promise.reject(toError(o.signal.reason, o.signal));
  const u = new URL(url), confidential = isPrivate(u, o);
  // Explicit auth exchanges and CurseForge (API terms §3.1, including Widget) never retain results.
  const ttl = (o.private || cfNoCache.test(u.hostname)) ? 0 : o.ttl ?? 3600_000;
  const base = JSON.stringify([o.method ?? "GET", url, o.vary ?? "", o.body ?? "", Object.entries(o.headers ?? {}).sort(), json]);
  const key = confidential ? createHmac("sha256", sessionSalt).update(base).digest("hex") : "http2:" + base;
  const db = ttl > 0 && !confidential ? store() : null;
  const hit = ttl > 0 ? (confidential ? transient.get(key) : db?.cacheGet(key)) : undefined;
  const maxBytes = o.maxBytes ?? 12e6;
  if (hit && Buffer.byteLength(hit.body) > maxBytes) return Promise.reject(new ProviderError("bad_response", "response exceeds caller size limit"));
  if (hit && hit.expires > Date.now()) return Promise.resolve({ text: hit.body, fromCache: true, stale: false, fetchedAt: hit.fetched });
  const frame = JSON.stringify([key, ttl, maxBytes, o.timeout, o.retries, o.answerStatus]);
  const previous = !o.private && inflight.get(frame);
  if (previous && !previous.stop.signal.aborted) return subscribe(previous, o.signal);
  const stop = new AbortController();
  const job: Job = {stop, subscribers: 0, promise: (async (): Promise<ParsedResult> => {
    try {
      const res = await rawFetch(url, { ...o, signal: stop.signal, headers: { ...(hit?.etag ? { "if-none-match": hit.etag } : {}), ...o.headers } });
      if (res.status === 304 && !hit) throw new ProviderError("bad_response", "304 without a cached representation", 304);
      if (res.status === 304 && hit) {
        if (confidential) remember(key, { ...hit, expires: Date.now() + ttl }); else db?.cacheTouch(key, ttl);
        return { text: hit.body, fromCache: true, stale: false, fetchedAt: hit.fetched };
      }
      if (res.status === 202 && (o.method ?? "GET") === "GET") {
        await res.body?.cancel().catch(() => {}); throw new ProviderError("bad_response", "provider queued this request; retry later", 202);
      }
      const text = Buffer.from(await readCapped(res, maxBytes)).toString("utf8");
      let parsed: unknown;
      if (json) { try { parsed = JSON.parse(text); } catch { throw new ProviderError("bad_response", "provider did not return JSON"); } }
      const now = Date.now(), etag = res.headers.get("etag");
      // This is a single-user cache and stores neither headers nor cookies, so "private", "no-cache" and Set-Cookie do not
      // rule it out. Many sites send those on every public page; `ttl` bounds how long a copy is used.
      const forbidStore = /\bno-store\b/i.test(res.headers.get("cache-control") ?? "");
      if (hit && forbidStore) {
        if (confidential) { if (transient.delete(key)) transientBytes -= Buffer.byteLength(hit.body); }
        else db?.cacheDelete(key);
      }
      if (ttl > 0 && !forbidStore && res.ok) {
        if (confidential) remember(key, {body: text, etag, fetched: now, expires: now + ttl});
        else db?.cachePut(key, etag, text, ttl);
      }
      return { text, ...(json ? { parsed } : {}), fromCache: false, stale: false, fetchedAt: now };
    } catch (e) {
      const err = toError(e, stop.signal);
      if (hit && !confidential && (err.kind === "down" || err.kind === "timeout" || err.kind === "rate_limit")) return { text: hit.body, fromCache: true, stale: true, fetchedAt: hit.fetched };
      throw err;
    }
  })() };
  if (!o.private) {
    inflight.set(frame, job);
    const clear = () => { if (inflight.get(frame) === job) inflight.delete(frame); };
    job.promise.then(clear, clear);
  }
  return subscribe(job, o.signal);
}
/** Public metadata can use SQLite; authenticated responses are memory-only and scoped to this credential. */
export function getText(url: string, o: ReqOptions = {}): Promise<TextResult> { return request(url, o, false); }
export async function getJson<T>(url: string, o: ReqOptions = {}): Promise<T> {
  const r = await request(url, o, true);
  try { return ("parsed" in r ? r.parsed : JSON.parse(r.text)) as T; }
  catch { throw new ProviderError("bad_response", "invalid cached JSON"); }
}
export function qs(o: Record<string, string | number | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  return p.toString();
}
