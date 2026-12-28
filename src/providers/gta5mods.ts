import type { ModRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getText } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { mapPool } from "../util/pool.ts";
import { store } from "../db.ts";
import { iso, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

/** No API. robots.txt disallows /search/ and downloads but allows category listings, which are indexed locally. */
const BASE = "https://www.gta5-mods.com";
const CATS = ["scripts", "vehicles", "weapons", "maps", "player", "misc", "tools", "paintjobs"];
const FRESH = 72 * 3600_000;
const int = (s: string | undefined): number | null => (s ? Number(s.replace(/[^\d]/g, "")) : null);
export function parseListing(html: string): ModRecord[] {
  return html.split(/<div class="file-list-obj">/).slice(1).flatMap((b) => {
    const m = /<a href="\/((?:scripts|vehicles|weapons|maps|player|misc|tools|paintjobs)\/[^"/]+)" title="([^"]*)"/.exec(b);
    if (!m) return [];
    const tags = [...(/<ul class="categories">([\s\S]*?)<\/ul>/.exec(b)?.[1] ?? "").matchAll(/<li>([^<]+)<\/li>/g)].map((t) => plain(t[1]!));
    const stars = Number(/title="([\d.]+) star rating"/.exec(b)?.[1] ?? NaN);
    const cat = m[1]!.split("/")[0]!;
    return [record({ provider: "gta5mods", id: m[1]!, game: "gta-v", name: m[2]!, author: plain(/<a href="\/users\/[^"]+" title="([^"]*)"/.exec(b)?.[1] ?? "") || null, summary: `${cat}: ${tags.join(", ")}`, url: `${BASE}/${m[1]}`, tags: [cat, ...tags], downloads: int(/title="([\d,]+) Downloads?"/.exec(b)?.[1]), likes: int(/title="([\d,]+) Likes?"/.exec(b)?.[1]), rating: Number.isFinite(stars) ? stars / 5 : null, latestVersion: plain(/<div class="version"[^>]*>([^<]*)</.exec(b)?.[1] ?? "") || null, deprecated: /\b(outdated|discontinued|redirect to new)\b/i.test(b.slice(0, 6000)) && saysDiscontinued(m[2]!) })];
  });
}
const page = async (path: string, ctx: Ctx, ttl = FRESH): Promise<string> => (await getText(`${BASE}/${path}`, { ttl, ...ctx })).text;
export const gta5mods: Provider = {
  id: "gta5mods", label: "GTA5-Mods", auth: "none", credential: null, indexed: true,
  coverage: "Partial. No API, and robots.txt forbids automated search, so the most-downloaded, highest-rated and latest pages of every category are indexed (roughly 1,000 mods, crawled politely over about 90 s in the background).",
  async sync(game, ctx) {
    const st = store().kv<{ at: number; total: number }>("gta5-sync");
    if (!ctx.force && st && Date.now() - st.at < FRESH) return { added: 0, total: st.total, skipped: true };
    const paths = CATS.flatMap((c) => ["most-downloaded", "highest-rated", "latest-uploads"].flatMap((s) => (c === "scripts" || c === "misc" ? [1, 2, 3, 4, 5] : [1, 2]).map((n) => `${c}/${s}/${n}`)));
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
    const p = Date.now() - (st?.at ?? 0) > FRESH ? this.sync!(game, {}) : null;
    if (p && !st) {
      // First use: the crawl takes over a minute, so answer from whatever has arrived when the caller's time is up.
      await Promise.race([p, new Promise<void>((r) => { ctx.signal ? ctx.signal.addEventListener("abort", () => r(), { once: true }) : setTimeout(r, 4000); })]);
    }
    p?.catch(() => undefined);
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
    return record({ provider: "gta5mods", id, game: "gta-v", name: plain(j.name), author: j.author ?? null, summary: plain(/property="og:description" content="([^"]*)"/.exec(h)?.[1] ?? "").replace(/^Description\s+/, ""), body: body || null, url: `${BASE}/${id}`, sourceUrl: repoLink(body), tags: old?.tags ?? [id.split("/")[0]!], downloads: stat("downloads"), likes: stat("likes"), rating: j.aggregateRating ? Number(j.aggregateRating.ratingValue) / 5 : null, createdAt: iso(j.datePublished), updatedAt: iso(j.dateModified), latestVersion: plain(/<h1>[\s\S]*?<span class="version">([^<]*)/.exec(h)?.[1] ?? "") || null, deprecated: saysDiscontinued(j.name + " " + body.slice(0, 600)) });
  },
  async versions(id, ctx) {
    const h = await page(id, ctx);
    const list = [...h.matchAll(/<i class="fa fa-file"><\/i>&nbsp;([^<]*?)\s*(?:<span>\(current\)<\/span>)?\s*<p>\s*<span class="num-downloads">([\d,]+) downloads[\s\S]*?<span class="num-downloads">([^<]+)<\/span>/g)].map((m, i) => ({ id: `${id}#${i}`, version: plain(m[1]!) || "?", publishedAt: iso(`${m[3]} UTC`), channel: "release" as const, gameVersions: [], loaders: [], dependencies: [], downloads: int(m[2]), changelog: null, files: [{ filename: id.split("/")[1]!, url: `${BASE}/${id}`, size: null, hashes: {}, primary: i === 0 }] })).filter((v, i, a) => a.findIndex((x) => x.version === v.version && x.publishedAt === v.publishedAt) === i);
    if (list.length) return list;
    // A page whose files were taken down still names a version in its heading.
    const v = plain(/<h1>[\s\S]*?<span class="version">([^<]*)/.exec(h)?.[1] ?? "");
    return v ? [{ id: `${id}#0`, version: v, publishedAt: null, channel: "unknown", gameVersions: [], loaders: [], dependencies: [], downloads: null, changelog: null, files: [] }] : [];
  },
};
