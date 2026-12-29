import type { ModRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getText } from "../util/http.ts";
import { normName, plain } from "../util/text.ts";
import { mapPool } from "../util/pool.ts";
import { store } from "../db.ts";
import type { Dependency } from "../types.ts";
import { iso, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

/** No API. robots.txt disallows /search/ and downloads but allows category listings, which are indexed locally. */
const BASE = "https://www.gta5-mods.com";
const CATS = ["scripts", "vehicles", "weapons", "maps", "player", "misc", "tools", "paintjobs"];
const FRESH = 72 * 3600_000;
const int = (s: string | undefined): number | null => (s ? Number(s.replace(/[^\d]/g, "")) : null);
/** GTA V ships as two games since 2025; a mod built for one often does not load in the other. Only what the listing says. */
export function editions(text: string): string[] {
  return [/\benhanced\s*(?:edition|version|&|\+|and legacy|compatible|\)|\])|[\[(]\s*enhanced|\bgen ?9\b|legacy\s*(?:&|\+|and|\/)\s*enhanced/i.test(text) && "Enhanced", /\blegacy\s*(?:edition|version|&|\+|only|\)|\])|[\[(]\s*legacy|enhanced\s*(?:&|\+|and|\/)\s*legacy/i.test(text) && "Legacy"].filter((x): x is string => !!x);
}
const FRAMEWORKS: [string, RegExp, string | null][] = [
  ["Script Hook V", /script ?hook ?v\b(?!\s*(?:\.net|dot ?net))/i, "gta5mods:tools/script-hook-v"], ["Script Hook V .NET", /script ?hook ?v ?(?:\.net|dot ?net)|SHVDN/i, "gta5mods:tools/scripthookv-net"],
  ["OpenIV", /\bopen ?iv\b/i, null], ["LSPD First Response", /\bLSPDFR\b|lspd first response/i, null], ["RAGE Plugin Hook", /rage ?plugin ?hook/i, null], ["NativeUI", /\bnativeui\b/i, null], ["LemonUI", /\blemonui\b/i, null],
];
/** Frameworks named in a requirement sentence or list. The site has no dependency field, so these are read from prose. */
export function frameworks(body: string, self: string): Dependency[] {
  const near = [...body.matchAll(/(?:requirements?|requires?|required|you(?:'ll| will)? need|prerequisites?|dependenc(?:y|ies))\b[\s\S]{0,240}/gi)].map((m) => m[0]).join(" ");
  return FRAMEWORKS.filter(([, re, uid]) => uid !== `gta5mods:${self}` && re.test(near)).map(([name, , uid]) => ({ uid, name, kind: "required", range: null, note: "read from the description; check the page" }));
}
/** The crawl under way for a data folder, shared so that one request never starts or waits for it twice. */
const crawls = new WeakMap<object, { done: Promise<unknown>; patience: number }>();
export function parseListing(html: string): ModRecord[] {
  return html.split(/<div class="file-list-obj">/).slice(1).flatMap((b) => {
    const m = /<a href="\/((?:scripts|vehicles|weapons|maps|player|misc|tools|paintjobs)\/[^"/]+)" title="([^"]*)"/.exec(b);
    if (!m) return [];
    const tags = [...(/<ul class="categories">([\s\S]*?)<\/ul>/.exec(b)?.[1] ?? "").matchAll(/<li>([^<]+)<\/li>/g)].map((t) => plain(t[1]!));
    const stars = Number(/title="([\d.]+) star rating"/.exec(b)?.[1] ?? NaN);
    const cat = m[1]!.split("/")[0]!;
    return [record({ provider: "gta5mods", id: m[1]!, game: "gta-v", name: m[2]!, author: plain(/<a href="\/users\/[^"]+" title="([^"]*)"/.exec(b)?.[1] ?? "") || null, summary: `${cat}: ${tags.join(", ")}`, url: `${BASE}/${m[1]}`, tags: [cat, ...tags], gameVersions: editions(`${m[2]} ${tags.join(" ")}`), downloads: int(/title="([\d,]+) Downloads?"/.exec(b)?.[1]), likes: int(/title="([\d,]+) Likes?"/.exec(b)?.[1]), rating: Number.isFinite(stars) ? stars / 5 : null, latestVersion: plain(/<div class="version"[^>]*>([^<]*)</.exec(b)?.[1] ?? "") || null, deprecated: /\b(outdated|discontinued|redirect to new)\b/i.test(b.slice(0, 6000)) && saysDiscontinued(m[2]!) })];
  });
}
const page = async (path: string, ctx: Ctx, ttl = FRESH): Promise<string> => (await getText(`${BASE}/${path}`, { ttl, ...ctx })).text;
export const gta5mods: Provider = {
  id: "gta5mods", label: "GTA5-Mods", auth: "none", credential: null, indexed: true,
  coverage: "Partial. No API, and robots.txt forbids automated search, so the most-downloaded, highest-rated and latest pages of every category are indexed (roughly 1,000 mods, crawled politely over about 90 s in the background).",
  async sync(game, ctx) {
    const st = store().kv<{ at: number; total: number }>("gta5-sync");
    if (!ctx.force && st && Date.now() - st.at < FRESH) return { added: 0, total: st.total, skipped: true };
    // Every category's most-downloaded first page comes first, so the well-known mods are there within seconds.
    const paths = CATS.flatMap((c) => ["most-downloaded", "highest-rated", "latest-uploads"].flatMap((s) => (c === "scripts" || c === "misc" ? [1, 2, 3, 4, 5] : [1, 2]).map((n) => `${c}/${s}/${n}`)))
      .sort((a, b) => Number(!a.endsWith("most-downloaded/1")) - Number(!b.endsWith("most-downloaded/1")));
    let done = 0, added = 0, failed = 0;
    let last: unknown;
    const ids = new Set<string>();
    await mapPool(paths, 3, async (p) => {
      try {
        const mods = parseListing(await page(p, ctx));
        mods.forEach((m) => ids.add(m.uid));
        // Keep any long text a detail fetch already stored.
        added += store().putMods(mods);
      } catch (e) { failed++; last = e; if (failed > 8) throw e; }
      ctx.onProgress?.(++done, paths.length, `${ids.size} mods`);
    }, ctx.signal);
    if (!ids.size) throw last ?? new ProviderError("bad_response", "no listings recognised; the site layout may have changed");
    store().setKv("gta5-sync", { at: Date.now(), total: ids.size });
    void game;
    return { added, total: ids.size, skipped: false };
  },
  async search(_q, game, ctx) {
    const st = store().kv<{ at: number }>("gta5-sync");
    if (Date.now() - (st?.at ?? 0) > FRESH) {
      const key = store();
      let c = crawls.get(key);
      if (!c) {
        c = { done: this.sync!(game, {}).catch(() => undefined).finally(() => crawls.delete(key)), patience: Date.now() + 5000 };
        crawls.set(key, c);
      }
      if (!st) {
        // First use: the crawl takes over a minute, so answer from what has arrived, leaving time to look the name up directly.
        let timer: NodeJS.Timeout | undefined;
        const left = Math.max(0, c.patience - Date.now());
        await Promise.race([c.done, new Promise<void>((r) => { ctx.signal?.addEventListener("abort", () => r(), { once: true }); timer = setTimeout(r, left); })]).finally(() => clearTimeout(timer));
      }
    }
    // A named mod may not be crawled yet; its address is usually its name, and mod pages are allowed.
    const slug = (_q.text.toLowerCase().match(/[a-z0-9]+/g) ?? []).join("-");
    if (!slug || slug.length > 60 || slug.split("-").length > 5 || store().searchName(_q.text, { game: game.key, limit: 3 }).some((m) => m.provider === "gta5mods" && normName(m.name) === normName(_q.text))) return [];
    // The crawl shares the site's polite pace, so these lookups can queue behind it. Past the first-use budget, move on.
    const patience = crawls.get(store())?.patience;
    const stop = patience === undefined ? null : AbortSignal.timeout(Math.max(500, patience + 2000 - Date.now()));
    const signal = stop && ctx.signal ? AbortSignal.any([stop, ctx.signal]) : (stop ?? ctx.signal);
    for (const cat of ["tools", "scripts"]) {
      const hit = await this.get(`${cat}/${slug}`, signal ? { ...ctx, signal } : ctx).catch(() => null);
      if (hit) return [hit];
    }
    return [];
  },
  async get(id, ctx) {
    if (!/^[a-z]+\/[\w-]+$/.test(id)) throw new ProviderError("not_found", "expected category/slug");
    const h = await page(id, ctx);
    const ld = /<script type="application\/ld\+json">\s*(\{[\s\S]*?\})\s*<\/script>/.exec(h)?.[1];
    if (!ld) throw new ProviderError("bad_response", "page layout not recognised");
    const j = JSON.parse(ld) as { name: string; author?: string; dateModified?: string; datePublished?: string; aggregateRating?: { ratingValue: string; reviewCount: string } };
    const body = plain(/<span class="description-body[^"]*"[^>]*>([\s\S]*?)<\/span>\s*(?:<\/div>|<a|<button)/.exec(h)?.[1] ?? "", 40_000);
    const old = store().getMod(`gta5mods:${id}`);
    const stat = (n: string): number | null => int(new RegExp(`class="num-${n}">([\\d,]+)<`).exec(h)?.[1]);
    return record({ provider: "gta5mods", id, game: "gta-v", name: plain(j.name), author: j.author ?? null, summary: plain(/property="og:description" content="([^"]*)"/.exec(h)?.[1] ?? "").replace(/^Description\s+/, ""), body: body || null, url: `${BASE}/${id}`, sourceUrl: repoLink(body), tags: old?.tags ?? [id.split("/")[0]!], gameVersions: editions(`${plain(j.name)} ${old?.tags.join(" ") ?? ""} ${body.slice(0, 600)}`), downloads: stat("downloads"), likes: stat("likes"), rating: j.aggregateRating ? Number(j.aggregateRating.ratingValue) / 5 : null, createdAt: iso(j.datePublished), updatedAt: iso(j.dateModified), latestVersion: plain(/<h1>[\s\S]*?<span class="version">([^<]*)/.exec(h)?.[1] ?? "") || null, deprecated: saysDiscontinued(j.name + " " + body.slice(0, 600)) });
  },
  async versions(id, ctx) {
    const h = await page(id, ctx);
    const about = plain(/<span class="description-body[^"]*"[^>]*>([\s\S]*?)<\/span>\s*(?:<\/div>|<a|<button)/.exec(h)?.[1] ?? "", 40_000);
    const dependencies = frameworks(about, id), gameVersions = editions(`${plain(/<h1>([\s\S]*?)<\/h1>/.exec(h)?.[1] ?? "")} ${about.slice(0, 600)}`);
    const list = [...h.matchAll(/<i class="fa fa-file"><\/i>&nbsp;([^<]*?)\s*(?:<span>\(current\)<\/span>)?\s*<p>\s*<span class="num-downloads">([\d,]+) downloads[\s\S]*?<span class="num-downloads">([^<]+)<\/span>/g)].map((m, i) => ({ id: `${id}#${i}`, version: plain(m[1]!) || "?", publishedAt: iso(`${m[3]} UTC`), channel: "release" as const, gameVersions, loaders: [], dependencies, downloads: int(m[2]), changelog: null, files: [{ filename: id.split("/")[1]!, url: `${BASE}/${id}`, size: null, hashes: {}, primary: i === 0 }] })).filter((v, i, a) => a.findIndex((x) => x.version === v.version && x.publishedAt === v.publishedAt) === i);
    if (list.length) return list;
    // A page whose files were taken down still names a version in its heading.
    const v = plain(/<h1>[\s\S]*?<span class="version">([^<]*)/.exec(h)?.[1] ?? "");
    return v ? [{ id: `${id}#0`, version: v, publishedAt: null, channel: "unknown", gameVersions, loaders: [], dependencies, downloads: null, changelog: null, files: [] }] : [];
  },
};
