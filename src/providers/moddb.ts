import type { ModRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { GAMES, type GameDef } from "../games.ts";
import { getText } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { iso, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";
import { store } from "../db.ts";

/**
 * ModDB has no public API, and its robots.txt disallows every URL with a query string, including search and
 * pagination. Mod Atlas honours that: it reads each game's listing pages, indexes them, and searches the index.
 */
const BASE = "https://www.moddb.com";
const FRESH = 24 * 3600_000;
export function parseListing(html: string, game: GameDef): ModRecord[] {
  return html.split(/<div class="row rowcontent/).slice(1).flatMap((r) => {
    const m = /<h4>\s*<a href="(\/(?:mods|games\/[^"/]+\/(?:addons|downloads|mods))\/[^"/]+)"[^>]*>([^<]+)<\/a>/.exec(r);
    if (!m) return [];
    const sub = plain(/<span class="subheading">([\s\S]*?)<\/span>/.exec(r)?.[1] ?? "").replace(/\s+/g, " ");
    return [record({ provider: "moddb", id: m[1]!.slice(1), game: game.key, name: m[2]!, summary: plain(/<p>([\s\S]*?)<\/p>/.exec(r)?.[1] ?? ""), url: BASE + m[1], tags: sub ? [sub.replace(/^(Released|TBD|Coming)\s*\S*\s*/i, "")].filter(Boolean) : [], updatedAt: iso(/<time datetime="([^"]+)"/.exec(r)?.[1]) })];
  });
}
async function page(id: string, ctx: Ctx): Promise<string> {
  if (!/^[\w/-]+$/.test(id)) throw new ProviderError("not_found", "malformed ModDB path");
  return (await getText(`${BASE}/${id}`, { ttl: 24 * 3600_000, ...ctx })).text;
}
const num = (h: string, label: string): number | null => {
  const m = new RegExp(`<h5>${label}</h5>\\s*<span class="summary">([\\s\\S]*?)</span>`).exec(h);
  const n = m ? Number(plain(m[1]!).replace(/[^\d]/g, "")) : NaN;
  return m && Number.isFinite(n) && n > 0 ? n : null;
};
export const moddb: Provider = {
  id: "moddb", label: "ModDB", auth: "none", credential: null, indexed: true,
  coverage: "Partial by design. ModDB offers no API and its robots.txt forbids automated search, so only each game's front listing pages (about 30 to 60 entries) are indexed.",
  async sync(game, ctx) {
    const k = `moddb-sync:${game.key}`;
    const st = store().kv<{ at: number; total: number }>(k);
    if (!ctx.force && st && Date.now() - st.at < FRESH) return { added: 0, total: st.total, skipped: true };
    const found: ModRecord[] = [];
    let err: unknown = null, okPages = 0;
    for (const section of ["mods", "addons"]) {
      await page(`games/${game.ids.moddb}/${section}`, ctx).then((h) => { okPages++; found.push(...parseListing(h, game)); }, (e: unknown) => { if (!(e instanceof ProviderError && e.kind === "not_found")) err = e; else okPages++; });
      ctx.onProgress?.(section === "mods" ? 1 : 2, 2, `${found.length} entries`);
    }
    if (!okPages && err) throw err;
    const added = store().putMods(found);
    store().setKv(k, { at: Date.now(), total: found.length });
    return { added, total: found.length, skipped: false };
  },
  async search(q, game, ctx) {
    await this.sync!(game, ctx);
    // The front pages hold a few dozen entries. A name or link can still be resolved: mod pages themselves are allowed.
    const linked = /moddb\.com\/(mods\/[\w-]+)/.exec(q.text)?.[1];
    const words = q.text.toLowerCase().replace(/['’]/g, "").match(/[a-z0-9]+/g) ?? [];
    const id = linked ?? (words.length && words.length <= 6 ? `mods/${words.join("-")}` : null);
    if (!id) return []; // the discovery layer reads the index
    try {
      const m = await this.get(id, ctx);
      return m.game === game.key ? [m] : [];
    } catch (e) {
      if (e instanceof ProviderError && (e.kind === "not_found" || e.kind === "bad_response")) return [];
      throw e;
    }
  },
  async get(id, ctx) {
    const h = await page(id, ctx);
    const title = plain(/<meta property="og:title" content="([^"]*)"/.exec(h)?.[1] ?? "").replace(/ (mod|addon) for .*$/, "");
    if (!title) throw new ProviderError("bad_response", "ModDB page layout not recognised");
    // An unknown address can answer 200 with a generic page; its canonical link then points elsewhere.
    const canonical = /<meta property="og:url" content="([^"]*)"/.exec(h)?.[1];
    if (canonical !== undefined && !/\/(?:mods|addons|downloads)\//.test(canonical)) throw new ProviderError("not_found", "no such ModDB page");
    const slug = /href="\/games\/([\w-]+)"[^>]*itemprop|"@id":"https:\/\/www\.moddb\.com\/games\/([\w-]+)"/.exec(h);
    const text = plain(/<div id="(?:profiledescription|articlecontent)"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/.exec(h)?.[1] ?? "", 40_000);
    const rating = Number(/itemprop="ratingValue" content="([\d.]+)"/.exec(h)?.[1] ?? NaN);
    return record({ provider: "moddb", id, game: GAMES.find((g) => g.ids.moddb && g.ids.moddb === (slug?.[1] ?? slug?.[2]))?.key ?? store().getMod(`moddb:${id}`)?.game ?? null, name: title, summary: /<meta property="og:description" content="([^"]*)"/.exec(h)?.[1] ?? "", body: text || null, url: `${BASE}/${id}`, sourceUrl: repoLink(text), rating: rating > 0 ? rating / 10 : null, likes: num(h, "Watchers"), updatedAt: iso(/<time itemprop="dateModified" datetime="([^"]+)"|Last Update<\/h5>[\s\S]{0,120}?datetime="([^"]+)"/.exec(h)?.slice(1).find(Boolean)) ?? store().getMod(`moddb:${id}`)?.updatedAt ?? null, deprecated: saysDiscontinued(title + " " + text.slice(0, 800)) });
  },
  async versions(id, ctx) {
    if (!id.startsWith("mods/")) return [];
    const h = await page(`${id}/downloads`, ctx);
    return [...h.matchAll(/<h4>\s*<a href="(\/mods\/[\w-]+\/downloads\/([\w-]+))"[^>]*>([^<]+)<\/a>[\s\S]*?<time datetime="([^"]+)"/g)].map((m) => ({ id: m[2]!, version: plain(m[3]!), publishedAt: iso(m[4]), channel: "unknown" as const, gameVersions: [], loaders: [], dependencies: [], downloads: null, changelog: null, files: [{ filename: plain(m[3]!), url: BASE + m[1], size: null, hashes: {}, primary: true }] }));
  },
};
