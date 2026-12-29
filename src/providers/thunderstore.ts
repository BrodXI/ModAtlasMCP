import { ProviderError } from "../types.ts";
import { store } from "../db.ts";
import { getJson, getText, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { log } from "../util/log.ts";
import { compareVersions } from "../util/version.ts";
import { iso, record, repoLink, type Provider } from "./base.ts";
import { BASE, FRESH, removedPackages, syncCatalogue, syncState, toVersion, type RawVersion } from "./thunderstore-catalogue.ts";
import { inspectThunderstore, OPERATIONS } from "./thunderstore-inspect.ts";

export { jsonArrayItems, parseDependency, syncState } from "./thunderstore-catalogue.ts";

interface Listing { name: string; namespace: string; description: string; categories: { name: string }[]; download_count: number; rating_count: number; last_updated: string; datetime_created: string; is_deprecated: boolean; is_nsfw: boolean; size: number }

/** Says why a package is gone, instead of a bare 404. */
function assertListed(community: string, fullName: string): void {
  const t = removedPackages(community)[fullName];
  if (t) throw new ProviderError("not_found", `${fullName} was removed from Thunderstore's ${community} catalogue; last listed ${new Date(t.seen).toISOString().slice(0, 10)}, absence noticed ${new Date(t.gone).toISOString().slice(0, 10)}`);
}
const split = (id: string): { community: string; team: string; name: string } => {
  const m = /^([^/]+)\/(.+)-([^-]+)$/.exec(id);
  if (!m) throw new ProviderError("not_found", `"${id}" is not a Thunderstore id; expected community/Team-Package`);
  return { community: m[1]!, team: m[2]!, name: m[3]! };
};
export const thunderstore: Provider = {
  id: "thunderstore", label: "Thunderstore", auth: "none", credential: null, indexed: true,
  coverage: "Complete. Each community's catalogue is synced into the local index, then searched offline; READMEs are fetched on demand.",
  sync: syncCatalogue,
  operations: OPERATIONS,
  inspect: inspectThunderstore,
  async search(q, game, ctx) {
    const community = game.ids.thunderstore!;
    const st = syncState(community);
    if (!st || Date.now() - st.at > FRESH) void syncCatalogue(game, {}).catch((e: Error) => log("warn", "thunderstore background sync failed", e.message));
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
    assertListed(community, `${team}-${name}`);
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
    assertListed(community, `${team}-${name}`);
    // The experimental endpoint returns only the newest version; that is enough to plan with until a sync fills in history.
    const p = await getJson<{ latest: RawVersion }>(`${BASE}/api/experimental/package/${team}/${name}/`, { ttl: 3600_000, ...ctx }).catch((e: unknown) => { if (cached) return null; throw e; });
    if (!p) return cached!;
    const latest = toVersion(p.latest, community);
    const merged = [latest, ...(cached ?? []).filter((v) => v.version !== latest.version)].sort((a, b) => compareVersions(b.version, a.version));
    // A lone newest version must not pose as the history, or the next sync would think it has it already.
    if (cached) store().putVersions(`thunderstore:${id}`, merged);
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
