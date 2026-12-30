export type ProviderId =
  | "thunderstore" | "modrinth" | "curseforge" | "nexus" | "steam" | "modio"
  | "gamebanana" | "moddb" | "github" | "gitlab" | "modworkshop" | "gta5mods";

export type ModKind = "mod" | "modpack" | "library" | "cosmetic" | "translation" | "map" | "tool" | "resource";

/** One mod as every provider reports it. `null` always means "the provider did not say". */
export interface ModRecord {
  /** `<provider>:<id>`, stable across calls. */
  uid: string;
  provider: ProviderId;
  id: string;
  /** Canonical Mod Atlas game key, or null when the provider does not tie the mod to a game. */
  game: string | null;
  name: string;
  author: string | null;
  summary: string;
  /** Long text (README or page description) once fetched. */
  body: string | null;
  url: string;
  sourceUrl: string | null;
  tags: string[];
  kind: ModKind;
  downloads: number | null;
  /** Endorsements, follows, likes, favourites or rating count: positive community signal. */
  likes: number | null;
  /** 0..1 average rating where the platform has real ratings. */
  rating: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  latestVersion: string | null;
  gameVersions: string[];
  loaders: string[];
  clientSide: Side | null;
  serverSide: Side | null;
  deprecated: boolean;
  nsfw: boolean;
  license: string | null;
  dependants: number | null;
  size: number | null;
  /** Provider-specific leftovers worth keeping (internal ids, required items...). */
  extra: Record<string, unknown>;
  fetchedAt: string;
}
export type Side = "required" | "optional" | "unsupported" | "unknown";

export type DepKind = "required" | "optional" | "incompatible" | "embedded";
export interface Dependency {
  uid: string | null;
  name: string;
  kind: DepKind;
  /** Constraint in the provider's own terms, normalised to a comparator string such as ">=1.2.3". */
  range: string | null;
  /** Provider version id the author pinned, when there is one. */
  versionId?: string | null;
  note?: string;
}
export interface FileRecord {
  filename: string;
  url: string | null;
  size: number | null;
  hashes: Record<string, string>;
  primary: boolean;
}
export interface VersionRecord {
  id: string;
  /** The requirements could not be read this time, so an empty list means unknown rather than none. */
  unread?: boolean;
  version: string;
  publishedAt: string | null;
  channel: "release" | "beta" | "alpha" | "unknown";
  gameVersions: string[];
  loaders: string[];
  dependencies: Dependency[];
  files: FileRecord[];
  downloads: number | null;
  changelog: string | null;
}

export interface ProviderQuery {
  text: string;
  limit: number;
  gameVersion?: string | null;
  loader?: string | null;
  tags?: string[];
  sort?: "relevance" | "updated" | "downloads";
  page?: number;
  /** Kinds the caller wants; null means any. A provider that separates kinds (Modrinth) searches those catalogues. */
  kinds?: readonly ModKind[] | null;
  /** Provider-specific class/category, platform and sort; never passed to unrelated providers. */
  category?: string;
  classId?: string;
  platform?: string;
  providerSort?: string;
  /** Exact lookup only: also match the text anywhere inside a title. */
  nameContains?: boolean;
}

/** Filters a caller can request that only some providers are able to enforce. */
export type FilterName = "category" | "classId" | "platform" | "providerSort" | "tags";
export type ErrorKind = "auth" | "rate_limit" | "down" | "timeout" | "not_found" | "bad_response" | "unsupported" | "cancelled";
export class ProviderError extends Error {
  kind: ErrorKind;
  status: number | null;
  constructor(kind: ErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    this.status = status;
  }
}
