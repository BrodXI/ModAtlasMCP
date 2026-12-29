import type { ModRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getCredential } from "../credentials.ts";
import { getJson, getText, qs } from "../util/http.ts";
import { plain } from "../util/text.ts";
import { pickAsset } from "./assets.ts";
import { iso, record, saysDiscontinued, type Ctx, type Provider } from "./base.ts";

const API = "https://api.github.com";
interface Repo { full_name: string; name: string; owner: { login: string }; description: string | null; html_url: string; stargazers_count: number; forks_count: number; open_issues_count: number; created_at: string; pushed_at: string; archived: boolean; fork: boolean; topics?: string[]; license: { spdx_id: string } | null; language: string | null; size: number; parent?: { full_name: string }; default_branch: string }
export function gh<T>(path: string, ttl: number, ctx: Ctx): Promise<T> {
  const t = getCredential("github");
  return getJson<T>(`${API}${path}`, { headers: { accept: "application/vnd.github+json", ...(t ? { authorization: `Bearer ${t}` } : {}) }, ttl, vary: t ? "key" : "", ...ctx }).catch((e: unknown) => {
    // GitHub reports an exhausted anonymous quota as 403.
    if (e instanceof ProviderError && e.kind === "auth" && /rate limit/i.test(e.message)) throw new ProviderError("rate_limit", "GitHub anonymous quota used up; a token raises it from 60 to 5000 requests an hour", e.status);
    throw e;
  });
}
const toRecord = (r: Repo, game: string | null, body: string | null): ModRecord =>
  record({
    provider: "github", id: r.full_name, game, name: r.name, author: r.owner.login, summary: r.description ?? "", body, url: r.html_url, sourceUrl: r.html_url, tags: [...(r.topics ?? []), ...(r.language ? [r.language] : [])], likes: r.stargazers_count, createdAt: iso(r.created_at), updatedAt: iso(r.pushed_at),
    license: r.license?.spdx_id ?? null, deprecated: r.archived || saysDiscontinued(r.description ?? ""), extra: { forks: r.forks_count, openIssues: r.open_issues_count, isFork: r.fork, forkOf: r.parent?.full_name, archived: r.archived },
  });
const ok = (id: string): string => {
  if (!/^[\w.-]+\/[\w.-]+$/.test(id)) throw new ProviderError("not_found", "expected owner/repository");
  return id;
};
export const github: Provider = {
  id: "github", label: "GitHub", auth: "optional", credential: "github",
  coverage: "Repository search by name, description, topic and README. Finds unreleased and source-only mods; repositories are not guaranteed to be mods, so results need the game's name in them.",
  async search(q, game, ctx) {
    const r = await gh<{ items: Repo[] }>(`/search/repositories?${qs({ q: `"${game.ids.github}" ${q.text} mod in:name,description,topics,readme`, per_page: Math.min(q.limit, 30), page: q.page ?? 1, ...(q.sort === "updated" ? { sort: "updated" } : {}) })}`, 3600_000, ctx);
    return r.items.map((x) => toRecord(x, game.key, null));
  },
  async get(id, ctx) {
    const r = await gh<Repo>(`/repos/${ok(id)}`, 6 * 3600_000, ctx);
    const md = await getText(`https://raw.githubusercontent.com/${r.full_name}/${r.default_branch}/README.md`, { ttl: 864e5, retries: 0, ...ctx }).catch(() => null);
    return toRecord(r, null, md ? plain(md.text, 60_000) : null);
  },
  async versions(id, ctx) {
    const r = await gh<{ id: number; tag_name: string; published_at: string; prerelease: boolean; body: string | null; assets: { name: string; browser_download_url: string; size: number; download_count: number; digest?: string | null }[] }[]>(`/repos/${ok(id)}/releases?per_page=20`, 3600_000, ctx);
    return r.map((v) => { const main = pickAsset(v.assets.map((a) => a.name)); return ({ id: String(v.id), version: v.tag_name, publishedAt: iso(v.published_at), channel: v.prerelease ? ("beta" as const) : ("release" as const), gameVersions: [], loaders: [], dependencies: [], downloads: v.assets.reduce((n, a) => n + a.download_count, 0), changelog: plain(v.body, 4000) || null, files: v.assets.map((a, i) => ({ filename: a.name, url: a.browser_download_url, size: a.size, hashes: (a.digest?.startsWith("sha256:") ? { sha256: a.digest.slice(7) } : {}) as Record<string, string>, primary: i === main })) }); });
  },
  async changelog(id, ctx) {
    return (await this.versions(id, ctx)).slice(0, 10).map((v) => `## ${v.version} (${v.publishedAt?.slice(0, 10)})\n${v.changelog ?? "(no text)"}`).join("\n\n") || null;
  },
};
export interface Issue { title: string; state: string; url: string; createdAt: string; updatedAt: string; comments: number; labels: string[] }
export async function githubIssues(repo: string, ctx: Ctx): Promise<Issue[]> {
  const r = await gh<{ title: string; state: string; html_url: string; created_at: string; updated_at: string; comments: number; labels: { name: string }[]; pull_request?: object }[]>(`/repos/${ok(repo)}/issues?state=all&per_page=50&sort=updated`, 6 * 3600_000, ctx);
  return r.filter((i) => !i.pull_request).map((i) => ({ title: plain(i.title, 200), state: i.state, url: i.html_url, createdAt: i.created_at, updatedAt: i.updated_at, comments: i.comments, labels: i.labels.map((l) => l.name) }));
}
