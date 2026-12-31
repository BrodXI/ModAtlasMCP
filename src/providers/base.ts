import type { CredentialId } from "../credentials.ts";
import type { GameDef } from "../games.ts";
import type { FilterName, ModKind, ModRecord, ProviderId, ProviderQuery, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { clip, plain } from "../util/text.ts";

/** The validated arguments of an "inspect" call. Every field is optional; adapters reject what they do not use. */
export interface ReadArgs {
  locator?: string | undefined; query?: string | undefined; game?: string | undefined; category?: string | number | undefined; gameVersion?: string | undefined; loader?: string | undefined;
  kind?: string | undefined; providerSort?: string | undefined; platform?: string | undefined; tags?: string[] | undefined; hashes?: string[] | undefined; page?: number | undefined; limit?: number | undefined; [k: string]: unknown;
}
/** Refuses arguments an operation would otherwise silently ignore. */
export function onlyArgs(args: ReadArgs, ...allowed: string[]): void {
  const extra = Object.keys(args).filter((k) => args[k] !== undefined && !allowed.includes(k));
  if (extra.length) throw new ProviderError("unsupported", `this operation does not use ${extra.join(", ")}; it takes ${allowed.join(", ") || "no arguments"}`);
}
export interface Ctx { signal?: AbortSignal }
export interface Provider {
  id: ProviderId;
  label: string;
  /** What works without a credential. */
  auth: "none" | "optional" | "required";
  credential: CredentialId | null;
  /** One honest sentence about reach and limits, shown by manage_providers. */
  coverage: string;
  /** True when searches run against the local index and cost no network round trip once synced. */
  indexed?: boolean;
  /** Provider-specific search filters this adapter really enforces. Searches that need another one skip it. */
  filters?: readonly FilterName[];
  /** Bounded, read-only detail operations offered through manage_providers "inspect": name -> one-line description. */
  operations?: Readonly<Record<string, string>>;
  inspect?(operation: string, args: ReadArgs, ctx: Ctx): Promise<unknown>;
  search(q: ProviderQuery, game: GameDef, ctx: Ctx): Promise<ModRecord[]>;
  /** Full details including long text. */
  get(id: string, ctx: Ctx): Promise<ModRecord>;
  versions(id: string, ctx: Ctx): Promise<VersionRecord[]>;
  /** Asks the provider whether one release has both. true: yes; false: none does; null: it cannot tell. */
  fits?(id: string, want: { gameVersion: string; loader: string }, ctx: Ctx): Promise<boolean | null>;
  changelog?(id: string, ctx: Ctx): Promise<string | null>;
  sync?(game: GameDef, ctx: Ctx & { onProgress?: (done: number, total: number, note: string) => void; force?: boolean }): Promise<{ added: number; total: number; skipped: boolean }>;
}
export const unsupported = (what: string): never => {
  throw new ProviderError("unsupported", what);
};

const has = (t: string, re: RegExp): boolean => re.test(t);
/** Sorts a listing into mod / modpack / library / cosmetic / ... from its own tags and wording. */
export function classify(name: string, tags: readonly string[], summary: string, dependencies = 0): ModKind {
  const t = tags.join(" | ").toLowerCase(), n = name.toLowerCase(), s = summary.toLowerCase();
  if (has(t, /\bmod ?packs?\b/) || has(n, /\bmod ?pack\b|\bcollection\b/) || dependencies > 25) return "modpack";
  if (has(n + " " + s, /translation|traducci|traduction|übersetzung|перевод|汉化|漢化|한글|日本語化|\btradu[cç]|简体|繁體/) || has(t, /translation|language/)) return "translation";
  if (has(t, /\blibrar(y|ies)\b|\bapi\b|framework/) || has(n, /\b(lib|api|core|library|framework)\b|(lib|api)$/)) return "library";
  if (has(t, /cosmetic|suits?\b|skins?\b|posters|emotes|boombox|tv videos|avatars?|clothing|player ?model|hair|makeup|livery|paintjob/) || has(n, /\b(suit|skin|skins|suits|cosmetics?|posters?|retexture|recolou?r|livery)\b/)) return "cosmetic";
  if (has(t, /resource ?pack|shader/)) return "resource";
  if (has(t, /\bmaps?\b/) && !has(t, /\bmods?\b/)) return "map";
  if (has(t, /\btools?\b/) && !has(t, /\bmods?\b/)) return "tool";
  return "mod";
}
/** Builds a record with every optional field explicitly "unknown". */
export function record(r: Partial<ModRecord> & Pick<ModRecord, "provider" | "id" | "game" | "name" | "url">, deps = 0): ModRecord {
  const summary = clip(plain(r.summary ?? "", 2000).replace(/\s+/g, " "), 600);
  const name = plain(r.name, 300).replace(/\s+/g, " ") || "(unnamed)";
  return {
    author: null, body: null, sourceUrl: null, tags: [], downloads: null, likes: null, rating: null, createdAt: null, updatedAt: null,
    latestVersion: null, gameVersions: [], loaders: [], clientSide: null, serverSide: null, nsfw: false, license: null,
    dependants: null, size: null, extra: {}, fetchedAt: new Date().toISOString(), ...r, name, summary, deprecated: !!r.deprecated || saysDiscontinued(name),
    uid: `${r.provider}:${r.id}`, kind: r.kind ?? classify(name, r.tags ?? [], summary, deps),
  };
}
export const isoFromUnix = (s: number | null | undefined): string | null => (s ? new Date(s * 1000).toISOString() : null);
export const iso = (s: string | null | undefined): string | null => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
/** First GitHub/GitLab repository link in some text. */
export function repoLink(s: string | null | undefined): string | null {
  const m = /https?:\/\/(?:www\.)?(github\.com|gitlab\.com)\/([\w.-]+)\/([\w.-]+)/i.exec(s ?? "");
  if (!m || /^(sponsors|orgs|topics|features|user-attachments|apps|marketplace)$/i.test(m[2]!)) return null;
  return `https://${m[1]!.toLowerCase()}/${m[2]}/${m[3]!.replace(/\.git$/, "").replace(/\.$/, "")}`;
}
/** Text a page uses to say it is dead. Only explicit statements by the author count. */
export const saysDiscontinued = (s: string): boolean =>
  /\b(this (mod|project|package) is (now )?(discontinued|deprecated|abandoned|no longer (maintained|supported|updated))|no longer (being )?(maintained|supported|updated)|(discontinued|abandoned|deprecated)\s*[-:!\]]|[\[(](discontinued|abandoned|deprecated|outdated|obsolete)[\])]|^\(?(outdated|deprecated)\b|\boutdated\s*$|use .{3,60} instead of this)/i.test(s);
