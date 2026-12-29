import { plain } from "../util/text.ts";

/** Readers for the public steamcommunity.com pages. They fill in what Valve's keyless API leaves out. */
const num = (s: string | undefined): number | null => (s ? Number(s.replace(/\D/g, "")) : null);
const line = (s: string | undefined): string => plain(s ?? "", 400).replace(/\s+/g, " ").trim();
/** Steam's 64-bit account ids start at this offset. BigInt keeps every digit. */
export const steamId64 = (account: string): string => (76561197960265728n + BigInt(account)).toString();

/** A Workshop item or collection id from a bare id, "steam:<id>" or any Workshop link. Always a string: ids are 64-bit. */
export function workshopId(ref: string): string | null {
  let s = ref.trim().replace(/^steam:(?=\d)/i, "");
  if (!/^\d+$/.test(s)) {
    const app = /^steam:\/\/(?:url\/CommunityFilePage\/(\d+)$|openurl\/(https?:\/\/.+)$)/i.exec(s);
    if (app?.[1]) s = app[1];
    else try {
      const u = new URL(app?.[2] ?? (/^(www\.)?steamcommunity\.com\//i.test(s) ? `https://${s}` : s));
      if (!/^(www\.)?steamcommunity\.com$/i.test(u.hostname) || !/^\/(sharedfiles|workshop)\/filedetails(\/|$)/i.test(u.pathname)) return null;
      s = u.searchParams.get("id") ?? /^\/\w+\/filedetails\/(?:\w+\/)?(\d+)/i.exec(u.pathname)?.[1] ?? "";
    } catch { return null; }
  }
  return /^[1-9]\d{0,19}$/.test(s) && BigInt(s) < 2n ** 64n ? s : null;
}

/** "Jun 15, 2020 @ 12:04am" in Steam's Pacific time; the year is left out for the current one. */
export function pageDate(s: string | undefined, now = new Date()): string | null {
  const m = /([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))? @ (\d{1,2}):(\d{2})(am|pm)/.exec(s ?? "");
  const month = m ? "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(m[1]!) / 3 : -1;
  if (!m || month < 0) return null;
  const at = (year: number): number => {
    const wall = Date.UTC(year, month, +m[2]!, (+m[4]! % 12) + (m[6] === "pm" ? 12 : 0), +m[5]!);
    const zone = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", timeZoneName: "longOffset" }).formatToParts(wall).find((p) => p.type === "timeZoneName")!.value;
    return wall + Number(/-(\d+)/.exec(zone)?.[1] ?? 8) * 3600_000;
  };
  let t = at(m[3] ? +m[3] : now.getUTCFullYear());
  if (!m[3] && t > now.getTime() + 864e5) t = at(now.getUTCFullYear() - 1);
  return new Date(t).toISOString();
}

/** Item ids in result order from a public Workshop browse page. */
export function browseIds(html: string): string[] {
  const ids = [...html.matchAll(/publishedfileid\\*":\\*"(\d{6,})/g)].map((m) => m[1]!);
  return [...new Set(ids.length ? ids : [...html.matchAll(/data-publishedfileid="(\d{6,})"/g)].map((m) => m[1]!))];
}
export interface BrowseRow { publishedfileid: string; creator?: string; star_rating?: number; total_votes?: number; num_children?: number; file_type?: number }
/** The browse page embeds its result list and the authors' names as JSON. */
export function browseData(html: string): { rows: Map<string, BrowseRow>; names: Map<string, string> } {
  const rows = new Map<string, BrowseRow>(), names = new Map<string, string>();
  try {
    const raw = /<script type="application\/json" id="valve-ssr-data"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
    if (!raw) return { rows, names };
    const q = JSON.parse((JSON.parse(raw) as { renderContext: { queryData: string } }).renderContext.queryData) as { queries: { queryKey: unknown[]; state: { data: unknown } }[] };
    for (const { queryKey: [k, id], state } of q.queries) {
      if (k === "workshop_browse") for (const r of (state.data as { results?: BrowseRow[] } | null)?.results ?? []) rows.set(r.publishedfileid, r);
      const name = k === "PlayerLinkDetails" ? (state.data as { public_data?: { persona_name?: string } } | null)?.public_data?.persona_name : null;
      if (name) names.set(String(id), name);
    }
  } catch { /* the layout changed; ids and API details still work */ }
  return { rows, names };
}
/** "Required items" listed on an item page. */
export function requiredItems(html: string): { id: string; name: string }[] {
  const at = html.indexOf('id="RequiredItems"');
  if (at < 0) return [];
  const block = html.slice(at, at + 40_000).split(/<div class="(?:panel|rightDetailsBlock|detailBox)/)[0]!;
  return [...block.matchAll(/filedetails\/\?id=(\d+)"[^>]*>\s*(?:<div class="requiredItem">\s*)?([^<]*)/g)].map((m) => ({ id: m[1]!, name: line(m[2]) }));
}
/** Content of the element whose opening tag ends at `from`, honouring nested divs. */
function divBody(html: string, from: number): string {
  let depth = 1;
  for (const m of html.slice(from).matchAll(/<(\/?)div\b/g)) if ((depth += m[1] ? -1 : 1) === 0) return html.slice(from, from + m.index);
  return "";
}
export interface PageChild { id: string; name: string; author: string | null; authorId: string | null; collection: boolean }
export interface ItemPage {
  title: string; app: string | null; description: string; tags: string[];
  /** The item's owner, and everyone credited. */
  owner: { id: string; name: string } | null; creators: { id: string; name: string }[];
  visitors: number | null; subscribers: number | null; favorites: number | null; ratings: number | null; stars: number | null;
  createdAt: string | null; updatedAt: string | null; changes: number | null; previews: string[];
  required: { id: string; name: string }[];
  /** Set for collections only. `listed` is the item count Steam prints. */
  children: PageChild[] | null; listed: number | null;
}
/** Reads an item or collection page, or null when the page shows no Workshop item. */
export function itemPage(html: string): ItemPage | null {
  // On a collection the first child has a title too, so the item's own one must come before the children.
  const kids = html.indexOf('class="collectionChildren"');
  const title = line(/<title>[^<]*?Workshop::([^<]*)<\/title>/.exec(html)?.[1]) || line(/class="workshopItemTitle">([^<]*)/.exec(html)?.[1]);
  if (!title || !html.includes('class="workshopItemTitle"')) return null;
  const crumbs = /class="breadcrumbs">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  const stat = (label: string): number | null => num(new RegExp(`<td>([\\d,]+)</td>\\s*<td>${label}`).exec(html)?.[1]);
  const start = html.indexOf('class="creatorsBlock"');
  const creators = start < 0 ? [] : [...html.slice(start, start + 60_000).split(/<div class="(?:panel|rightDetailsBlock)/)[0]!.matchAll(/data-miniprofile="(\d+)"[\s\S]*?class="friendBlockContent">\s*([^<]*)/g)].map((m) => ({ id: steamId64(m[1]!), name: line(m[2]) }));
  // The breadcrumb names the owner; the credit list can start with a contributor.
  const link = /profiles\/(\d{17})\/myworkshopfiles[^>]*>([^<]*)'s Workshop/.exec(crumbs), shown = line(/myworkshopfiles[^>]*>([^<]*)'s Workshop/.exec(crumbs)?.[1]);
  const owner = link ? { id: link[1]!, name: line(link[2]) } : creators.find((c) => c.name === shown) ?? (creators.length === 1 ? creators[0]! : null);
  const labels = [...html.matchAll(/class="detailsStatLeft">([^<]*)/g)].map((m) => line(m[1])), values = [...html.matchAll(/class="detailsStatRight">([^<]*)/g)].map((m) => line(m[1]));
  const detail = (l: string): string | undefined => values[labels.indexOf(l)];
  const d = /class="workshopItemDescription"[^>]*>/.exec(html);
  let children: PageChild[] | null = null;
  if (kids >= 0) {
    const block = html.slice(kids);
    children = [...block.matchAll(/id="sharedfile_(\d+)" class="(collectionItem|workshopItemPreviewHolder)[\s"]([\s\S]*?)(?=id="sharedfile_\d+" class=|$)/g)].map((m) => {
      const by = /workshopItemAuthorName"><a href="([^"]*)"[^>]*>([^<]*)/.exec(m[3]!);
      return { id: m[1]!, name: line(/class="workshopItemTitle[^"]*">([^<]*)/.exec(m[3]!)?.[1]), author: line(by?.[2]) || null, authorId: /profiles\/(\d{17})/.exec(by?.[1] ?? "")?.[1] ?? null, collection: m[2] !== "collectionItem" };
    });
  }
  return {
    title, app: /steamcommunity\.com\/app\/(\d+)/.exec(crumbs)?.[1] ?? null, description: d ? plain(divBody(html, d.index + d[0].length), 40_000) : "",
    tags: [...new Set([...html.matchAll(/requiredtags(?:%5B%5D|\[\])=[^"]*">([^<]+)/g)].map((m) => line(m[1])))],
    owner, creators, visitors: stat("Unique Visitors"), subscribers: stat("Current Subscribers"), favorites: stat("Current Favorites"),
    ratings: num(/class="numRatings">\s*([\d,]+) rating/.exec(html)?.[1]), stars: num(/(\d)-star_large\.png/.exec(html)?.[1]),
    createdAt: pageDate(detail("Posted")), updatedAt: pageDate(detail("Updated") ?? detail("Posted")), changes: num(/class="detailsStatNumChangeNotes">\s*([\d,]+)/.exec(html)?.[1]),
    previews: [...html.matchAll(/id="thumb_screenshot_\d+"\s*>\s*<img src="([^"?]+)/g)].map((m) => m[1]!), required: requiredItems(html),
    children, listed: children ? num(/class="childCount">\(([\d,]+)/.exec(html)?.[1]) : null,
  };
}
/** Steam's own "nothing to see here" answer: an empty shell of the item route. It does not say why. */
export const isEmptyItemPage = (html: string): boolean => /"route":"\/(?:sharedfiles|workshop)\/filedetails\/?"/.test(html);
export interface Change { at: string; by: string | null; text: string }
export function changelogPage(html: string): { changes: Change[]; pages: number } {
  const changes = html.split('class="changelog headline"').slice(1).flatMap((b) => {
    const p = /<p id="(\d+)">([\s\S]*?)<\/p>/.exec(b);
    return p ? [{ at: new Date(Number(p[1]) * 1000).toISOString(), by: line(/class="changelog author">by <a[^>]*>([^<]*)/.exec(b)?.[1]) || null, text: plain(p[2]!, 2000).trim() }] : [];
  });
  return { changes, pages: Math.max(1, ...[...html.matchAll(/changelog\/\d+\?p=(\d+)/g)].map((m) => Number(m[1]))) };
}
