import type { ModRecord, VersionRecord } from "./types.ts";
import { ProviderError } from "./types.ts";
import { parseUid } from "./providers/index.ts";
import { githubIssues, type Issue } from "./providers/github.ts";
import { store } from "./db.ts";
import { gameByKey } from "./games.ts";
import { looksLikeInjection } from "./util/text.ts";
import { inspectUrl, type Artifact } from "./analysis/inspect.ts";
import { allowedDownload } from "./analysis/zip.ts";
import { successors } from "./discovery/search.ts";

export type Section = "readme" | "changelog" | "versions" | "dependencies" | "issues" | "source" | "alternatives" | "web";
export interface Dossier {
  mod: ModRecord;
  versions: VersionRecord[] | null;
  changelog: string | null;
  issues: { repo: string; open: number; closed: number; complaints: Issue[]; recent: Issue[] } | null;
  artifact: Artifact | null;
  requirements: string[];
  install: string[];
  incompatibilities: string[];
  successors: ModRecord[];
  webQueries: string[];
  errors: Record<string, string>;
  injection: boolean;
  fetchedAt: string;
}
const COMPLAINT = /\b(crash|broken|bug|lag|desync|not work|doesn'?t work|incompatib|conflict|corrupt|freeze|stuck|error|exception|softlock|fps)/i;
const pick = (body: string, re: RegExp, n: number): string[] => body.split(/\n+|(?<=[.!?])\s+/).map((l) => l.replace(/^[\s\-*#>•]+/, "").trim()).filter((l) => l.length > 8 && l.length < 320 && re.test(l)).slice(0, n);

export async function research(uid: string, want: ReadonlySet<Section>, signal?: AbortSignal): Promise<Dossier> {
  const { provider, id } = parseUid(uid);
  const ctx = signal ? { signal } : {};
  const errors: Record<string, string> = {};
  let detailsError: unknown;
  const attempt = async <T,>(name: string, on: boolean, f: () => Promise<T>): Promise<T | null> => {
    if (!on) return null;
    try { return await f(); } catch (e) { if (signal?.aborted) throw e; if (name === "details") detailsError = e; errors[name] = e instanceof ProviderError ? `${e.kind}: ${e.message}` : (e as Error).message; return null; }
  };
  const [fresh, versions, changelog] = await Promise.all([
    attempt("details", true, () => provider.get(id, ctx)),
    attempt("versions", want.has("versions") || want.has("dependencies") || want.has("source"), () => provider.versions(id, ctx)),
    attempt("changelog", want.has("changelog"), () => (provider.changelog ? provider.changelog(id, ctx) : Promise.reject(new ProviderError("unsupported", `${provider.label} publishes no changelogs`)))),
  ]);
  // These providers implement their own policy-approved fallback. Never resurrect a private,
  // removed or restricted project from a generic legacy database record.
  const old = provider.id === "curseforge" || provider.id === "modio" ? null : store().getMod(uid);
  if (!fresh && !old) { if (detailsError instanceof ProviderError) throw detailsError; throw new ProviderError("not_found", errors.details ?? "mod not found"); }
  const mod: ModRecord = fresh ? { ...fresh, game: fresh.game ?? old?.game ?? null, author: fresh.author ?? old?.author ?? null } : old!;
  if (fresh) store().putMods([mod]);
  const repo = /github\.com\/([\w.-]+\/[\w.-]+)/.exec(mod.sourceUrl ?? "")?.[1];
  const issues = await attempt("issues", want.has("issues") && !!repo, async () => {
    const l = await githubIssues(repo!, ctx);
    return { repo: repo!, open: l.filter((i) => i.state === "open").length, closed: l.filter((i) => i.state !== "open").length, complaints: l.filter((i) => i.state === "open" && COMPLAINT.test(i.title + " " + i.labels.join(" "))).sort((a, b) => b.comments - a.comments).slice(0, 8), recent: l.slice(0, 5) };
  });
  const file = versions?.[0]?.files.find((f) => f.primary) ?? versions?.[0]?.files[0];
  const artifact = await attempt("source", want.has("source"), async () => {
    if (!file?.url || !allowedDownload(file.url)) throw new ProviderError("unsupported", `${provider.label} offers no direct file link to inspect`);
    return inspectUrl(file.url, { patches: true }, signal);
  });
  const body = mod.body ?? "";
  const g = gameByKey(mod.game)?.name ?? "";
  return {
    mod, versions, changelog, issues, artifact, errors,
    requirements: pick(body, /\b(requires?|required|needs?|depends? on|dependenc|must have|prerequisite)\b/i, 6),
    install: pick(body, /\b(install|extract|drop (it|the|this)|unzip|place (it|the|this)|copy (it|the)|everyone|all players|client.?side|server.?side|host only)\b/i, 8),
    incompatibilities: pick(body, /\b(incompatib|not compatible|conflicts? with|known issue|does ?n[o']t work with|breaks with)\b/i, 8),
    successors: want.has("alternatives") || mod.deprecated ? successors(mod) : [],
    webQueries: [`"${mod.name}" ${g} mod review OR bug OR crash site:reddit.com`, `"${mod.name}" ${g} mod compatibility issues ${new Date().getFullYear()}`, `"${mod.name}" ${g} mod showcase site:youtube.com`],
    injection: looksLikeInjection(`${mod.summary} ${body} ${changelog ?? ""}`), fetchedAt: new Date().toISOString(),
  };
}
