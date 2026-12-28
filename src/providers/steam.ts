import type { Dependency, ModRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getCredential } from "../credentials.ts";
import { GAMES } from "../games.ts";
import { store } from "../db.ts";
import { getJson, getText, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { isoFromUnix, record, repoLink, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

interface Item { publishedfileid: string; result: number; consumer_app_id?: number; consumer_appid?: number; creator: string; title: string; description?: string; file_description?: string; time_created: number; time_updated: number; subscriptions: number; favorited: number; lifetime_subscriptions: number; views: number; file_size: string | number; banned: number | boolean; tags?: { tag: string }[]; vote_data?: { score: number; votes_up: number; votes_down: number }; children?: { publishedfileid: string }[]; maybe_inappropriate_sex?: boolean }

/** Project Zomboid authors put "Mod ID: x" in the description; servers need it next to the Workshop id. */
export function zomboidIds(desc: string): { modIds: string[]; maps: string[] } {
  const all = (re: RegExp): string[] => [...new Set([...desc.matchAll(re)].map((m) => m[1]!.trim().replace(/^\\/, "")).filter((s) => s.length > 0 && s.length < 90))];
  return { modIds: all(/^\s*mod\s*id\s*:\s*([^\r\n]+?)\s*$/gim), maps: all(/^\s*map\s*folder\s*:\s*([^\r\n]+?)\s*$/gim) };
}
function toRecord(i: Item): ModRecord {
  const app = String(i.consumer_app_id ?? i.consumer_appid ?? "");
  const game = GAMES.find((g) => g.ids.steam === app)?.key ?? (app ? `steam-${app}` : null);
  const desc = plain(i.description ?? i.file_description ?? "", 40_000);
  const tags = (i.tags ?? []).map((t) => t.tag);
  const builds = tags.flatMap((t) => /^build\s*(\d+)/i.exec(t)?.[1] ?? []);
  const z = app === "108600" ? zomboidIds(desc) : null;
  return record({
    provider: "steam", id: i.publishedfileid, game, name: i.title, author: null, summary: desc.slice(0, 500), body: desc || null, url: `https://steamcommunity.com/sharedfiles/filedetails/?id=${i.publishedfileid}`,
    sourceUrl: repoLink(desc), tags, downloads: i.lifetime_subscriptions ?? i.subscriptions ?? null, likes: i.favorited ?? null, rating: i.vote_data ? i.vote_data.score : null,
    createdAt: isoFromUnix(i.time_created), updatedAt: isoFromUnix(i.time_updated), gameVersions: builds, size: Number(i.file_size) || null, nsfw: !!i.maybe_inappropriate_sex,
    deprecated: !!i.banned || saysDiscontinued(`${i.title} ${desc.slice(0, 600)}`),
    extra: { creator: i.creator, subscribers: i.subscriptions, views: i.views, ...(z?.modIds.length ? { modIds: z.modIds } : {}), ...(z?.maps.length ? { maps: z.maps } : {}), ...(i.children ? { children: i.children.map((c) => c.publishedfileid) } : {}) },
  });
}
/** Keyless batch lookup, up to 100 items per request. */
export async function workshopItems(ids: string[], ctx: Ctx): Promise<ModRecord[]> {
  const out: ModRecord[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    const body = `itemcount=${part.length}&` + part.map((id, n) => `publishedfileids%5B${n}%5D=${id}`).join("&");
    const r = await getJson<{ response: { publishedfiledetails: Item[] } }>("https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, ttl: 3 * 3600_000, ...ctx });
    out.push(...r.response.publishedfiledetails.filter((x) => x.result === 1 && x.title).map(toRecord));
  }
  return out;
}
/** Item ids in result order from a public Workshop browse page. */
export function browseIds(html: string): string[] {
  const ids = [...html.matchAll(/publishedfileid\\*":\\*"(\d{6,})/g)].map((m) => m[1]!);
  return [...new Set(ids.length ? ids : [...html.matchAll(/data-publishedfileid="(\d{6,})"/g)].map((m) => m[1]!))];
}
/** "Required items" and app requirements listed on an item page. */
export function requiredItems(html: string): { id: string; name: string }[] {
  const at = html.indexOf('id="RequiredItems"');
  if (at < 0) return [];
  const block = html.slice(at, at + 40_000).split(/<div class="(?:panel|rightDetailsBlock|detailBox)/)[0]!;
  return [...block.matchAll(/filedetails\/\?id=(\d+)"[^>]*>\s*(?:<div class="requiredItem">\s*)?([^<]*)/g)].map((m) => ({ id: m[1]!, name: plain(m[2] ?? "") }));
}

export const steam: Provider = {
  id: "steam", label: "Steam Workshop", auth: "optional", credential: "steam",
  coverage: "Without a key: public browse pages for search plus Valve's keyless item API for details. A Steam Web API key switches search to the official QueryFiles endpoint. Steam keeps no public version history.",
  async search(q, game, ctx) {
    const app = game.ids.steam!;
    const tags = [...(q.tags ?? []), ...(q.gameVersion && app === "108600" ? [`Build ${q.gameVersion.replace(/^b(uild)?\s*/i, "").split(".")[0]}`] : [])];
    const key = getCredential("steam");
    if (key) {
      const tagArgs = Object.fromEntries(tags.map((t, i) => [`requiredtags[${i}]`, t]));
      const r = await getJson<{ response: { publishedfiledetails?: Item[] } }>(`https://api.steampowered.com/IPublishedFileService/QueryFiles/v1/?${qs({ query_type: q.sort === "updated" ? 21 : 12, appid: app, search_text: q.text, numperpage: Math.min(q.limit, 100), page: q.page ?? 1, return_tags: "true", return_vote_data: "true", return_children: "true", return_metadata: "true", filetype: 0, ...tagArgs })}`, { headers: { "x-webapi-key": key }, vary: "key", ttl: 1800_000, ...ctx });
      return (r.response.publishedfiledetails ?? []).filter((x) => x.result === 1).map(toRecord);
    }
    const tagQs = tags.map((t) => `&requiredtags%5B%5D=${encodeURIComponent(t)}`).join("");
    const sort = q.sort === "updated" ? "lastupdated" : q.sort === "downloads" ? "totaluniquesubscribers" : "textsearch";
    const { text } = await getText(`https://steamcommunity.com/workshop/browse/?${qs({ appid: app, searchtext: q.text, browsesort: sort, section: "readytouseitems", p: q.page ?? 1 })}${tagQs}`, { ttl: 3600_000, ...ctx });
    return (await workshopItems(browseIds(text).slice(0, q.limit), ctx)).filter((m) => m.game === game.key || m.game === `steam-${app}`);
  },
  async get(id, ctx) {
    const [m] = await workshopItems([id], ctx);
    if (!m) throw new ProviderError("not_found", "no such public Workshop item");
    return m;
  },
  async versions(id, ctx) {
    const m = await this.get(id, ctx);
    const rev = `${id}@${m.updatedAt}`;
    const known = store().getVersions(m.uid)?.[0];
    // Requirements only change when the item does, so one page read per revision is enough.
    if (known?.id === rev && !known.unread) return [known];
    let deps: Dependency[], unread = false;
    const kids = m.extra.children as string[] | undefined;
    if (kids) deps = kids.map((k) => ({ uid: `steam:${k}`, name: k, kind: "required", range: null }));
    else {
      deps = await getText(`https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`, { ttl: 6 * 3600_000, ...ctx }).then(({ text }) => requiredItems(text).map((r): Dependency => ({ uid: `steam:${r.id}`, name: r.name, kind: "required", range: null })), (e: ProviderError) => {
        if (e.kind !== "rate_limit") throw e;
        unread = true;
        return [];
      });
    }
    const v = { id: rev, ...(unread ? { unread } : {}), version: (m.updatedAt ?? "").slice(0, 10) || "current", publishedAt: m.updatedAt, channel: "release" as const, gameVersions: m.gameVersions, loaders: [], dependencies: deps, files: [], downloads: m.downloads, changelog: null };
    store().putVersions(m.uid, [v]);
    return [v];
  },
  async changelog(id, ctx) {
    const { text } = await getText(`https://steamcommunity.com/sharedfiles/filedetails/changelog/${id}`, { ttl: 6 * 3600_000, ...ctx });
    const parts = [...text.matchAll(/<div class="changelog headline">\s*([\s\S]*?)<\/div>[\s\S]*?<p id="\d+">([\s\S]*?)<\/p>/g)].slice(0, 10);
    return parts.map((m) => `## ${plain(m[1]!)}\n${plain(m[2]!, 2000) || "(no text)"}`).join("\n\n") || null;
  },
};
