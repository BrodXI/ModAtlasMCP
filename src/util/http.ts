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
  "steamcommunity.com": { perSec: 1, burst: 8, parallel: 3 },
  "api.steampowered.com": { perSec: 4, burst: 10, parallel: 4 },
  "gamebanana.com": { perSec: 3, burst: 8, parallel: 4 },
  "www.moddb.com": { perSec: 1, burst: 3, parallel: 2 },
  "www.gta5-mods.com": { perSec: 1, burst: 4, parallel: 2 },
  "api.github.com": { perSec: 1, burst: 8, parallel: 4 },
  "api.curseforge.com": { perSec: 5, burst: 15, parallel: 6 },
  "api.cfwidget.com": { perSec: 2, burst: 6, parallel: 3 },
  "api.mod.io": { perSec: 1, burst: 20, parallel: 4 }, // documented: 60/min per token
};
const DEFAULT: Limit = { perSec: 3, burst: 6, parallel: 4 };
interface Host { l: Limit; tokens: number; at: number; active: number; wait: (() => void)[]; fails: number; openUntil: number; limited: number; limitedUntil: number }
const hosts = new Map<string, Host>();
function host(h: string): Host {
  let s = hosts.get(h);
  if (!s) {
    const l = LIMITS[h] ?? DEFAULT;
    hosts.set(h, (s = { l, tokens: l.burst, at: Date.now(), active: 0, wait: [], fails: 0, openUntil: 0, limited: 0, limitedUntil: 0 }));
  }
  return s;
}
/** Test hook. */
export function resetHosts(): void { hosts.clear(); inflight.clear(); }

async function acquire(s: Host, signal?: AbortSignal): Promise<void> {
  while (s.active >= s.l.parallel) await new Promise<void>((r) => s.wait.push(r));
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
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** Cache lifetime in ms; 0 disables caching. */
  ttl?: number;
  timeout?: number;
  retries?: number;
  signal?: AbortSignal;
  maxBytes?: number;
  /** Extra cache-key text, for example whether a credential was attached. Never put a secret here. */
  vary?: string;
}
export interface TextResult { text: string; fromCache: boolean; stale: boolean; fetchedAt: number }

function toError(e: unknown, outer?: AbortSignal): ProviderError {
  if (e instanceof ProviderError) return e;
  if (outer?.aborted) return new ProviderError(outer.reason instanceof ProviderError ? outer.reason.kind : "cancelled", "request cancelled");
  const err = e as Error & { cause?: { code?: string; message?: string } };
  if (err.name === "TimeoutError" || err.name === "AbortError") return new ProviderError("timeout", "no answer in time");
  return new ProviderError("down", `network error: ${err.cause?.code ?? err.cause?.message ?? err.message}`);
}
function statusError(status: number, body: string): ProviderError {
  const hint = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140);
  // A bot challenge is the site saying no to automated clients. It is reported, never worked around.
  if (/just a moment\.\.\.|cf-chl|challenge-platform/i.test(body)) return new ProviderError("rate_limit", "the site answered with a bot challenge; Mod Atlas does not bypass these, try again later", status);
  if (status === 401 || status === 403) return new ProviderError("auth", `HTTP ${status}${hint ? `: ${hint}` : ""}`, status);
  if (status === 404 || status === 410) return new ProviderError("not_found", `HTTP ${status}`, status);
  if (status === 429) return new ProviderError("rate_limit", "HTTP 429: rate limited", status);
  if (status >= 500 && status !== 501) return new ProviderError("down", `HTTP ${status}`, status);
  return new ProviderError("bad_response", `HTTP ${status}${hint ? `: ${hint}` : ""}`, status);
}

/** One network round trip with pacing, retry, backoff and a per-host circuit breaker. No caching. */
export async function rawFetch(url: string, o: ReqOptions = {}): Promise<Response> {
  const h = host(new URL(url).host);
  const retries = o.retries ?? 2;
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
      const res = await fetch(url, {
        method: o.method ?? "GET", body: o.body ?? null, redirect: "follow",
        headers: { "user-agent": USER_AGENT, accept: "application/json, text/html;q=0.8, */*;q=0.5", ...o.headers },
        signal: o.signal ? AbortSignal.any([sig, o.signal]) : sig,
      });
      if (res.ok || res.status === 304) { h.fails = 0; h.limited = 0; return res; }
      err = statusError(res.status, (await res.text().catch(() => "")).slice(0, 2000));
      const ra = Number(res.headers.get("retry-after") ?? res.headers.get("x-ratelimit-reset") ?? NaN);
      if (err.kind === "rate_limit" && Number.isFinite(ra) && ra < 1e6) {
        wait = ra * 1000;
        h.tokens = Math.min(h.tokens, -ra * h.l.perSec);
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

const inflight = new Map<string, Promise<TextResult>>();
/** Cached, de-duplicated text request. Serves a stale copy when the provider is failing. */
export function getText(url: string, o: ReqOptions = {}): Promise<TextResult> {
  const key = `${o.method ?? "GET"} ${url}${o.vary ? ` ~${o.vary}` : ""}${o.body ? ` ${o.body}` : ""}`;
  const ttl = o.ttl ?? 3600_000;
  const db = store();
  const hit = ttl > 0 ? db.cacheGet(key) : null;
  if (hit && hit.expires > Date.now()) return Promise.resolve({ text: hit.body, fromCache: true, stale: false, fetchedAt: hit.fetched });
  const running = inflight.get(key);
  // Joining is only safe when both callers can live with one shared cancellation, so signalled requests join too
  // but fall back to their own request if the first caller cancelled.
  if (running) return running.catch((e: unknown) => {
    if (e instanceof ProviderError && (e.kind === "cancelled" || e.kind === "timeout") && !o.signal?.aborted) return getText(url, o);
    throw e;
  });
  const p = (async (): Promise<TextResult> => {
    try {
      const res = await rawFetch(url, { ...o, headers: { ...(hit?.etag ? { "if-none-match": hit.etag } : {}), ...o.headers } });
      if (res.status === 304 && hit) {
        db.cacheTouch(key, ttl);
        return { text: hit.body, fromCache: true, stale: false, fetchedAt: hit.fetched };
      }
      const text = Buffer.from(await readCapped(res, o.maxBytes ?? 12e6).catch((e: unknown) => { throw toError(e, o.signal); })).toString("utf8");
      if (ttl > 0) db.cachePut(key, res.headers.get("etag"), text, ttl);
      return { text, fromCache: false, stale: false, fetchedAt: Date.now() };
    } catch (e) {
      const err = toError(e, o.signal);
      if (hit && (err.kind === "down" || err.kind === "timeout" || err.kind === "rate_limit")) return { text: hit.body, fromCache: true, stale: true, fetchedAt: hit.fetched };
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}
export async function getJson<T>(url: string, o: ReqOptions = {}): Promise<T> {
  const r = await getText(url, o);
  try {
    return JSON.parse(r.text) as T;
  } catch {
    throw new ProviderError("bad_response", "provider did not return JSON");
  }
}
export function qs(o: Record<string, string | number | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  return p.toString();
}
