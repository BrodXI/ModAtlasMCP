import { createHash, randomBytes } from "node:crypto";
import { store } from "../db.ts";
import type { FileRecord, ModKind, ProviderId, Side } from "../types.ts";
import type { Finding, Level } from "../analysis/compat.ts";

export interface PackEntry {
  uid: string; name: string; author: string | null; provider: ProviderId; url: string; kind: ModKind;
  role: "pick" | "dependency" | "base";
  category: string | null;
  version: { id: string; version: string; publishedAt: string | null; file: FileRecord | null; latest: boolean };
  dependsOn: string[]; requiredBy: string[];
  clientSide: Side | null; serverSide: Side | null;
  score: number | null; confidence: string | null; reasons: string[];
  /** Workshop internal ids, map folders. */
  modIds?: string[]; maps?: string[];
  /** Instance folder for content that is not a mod; absent means mods. */
  folder?: "resourcepacks" | "shaderpacks";
}
export interface Pack {
  id: string; name: string; game: string; gameVersion: string | null; loader: string | null; loaderVersion: string | null;
  experience: string; createdAt: string; updatedAt: string;
  /** In load order. */
  entries: PackEntry[];
  findings: Finding[];
  verdict: { level: Level; summary: string };
  /** Every automatic removal, swap or trim, with its reason. */
  changes: string[];
  alternatives: Record<string, { uid: string; name: string; why: string }[]>;
  external: { by: string; name: string; note?: string }[];
  shortfall: string | null;
  exclude: string[];
}
export const newPackId = (): string => "pack_" + randomBytes(5).toString("hex");
/** Discovery remains usable, but CurseForge API/SDK data must not be persisted by default. */
export function assertPackPersistenceAllowed(p: Pack): void {
  if (p.entries.some(e => e.provider === "curseforge" || e.uid.startsWith("curseforge:") || e.dependsOn.some(id => id.startsWith("curseforge:"))) ||
      Object.entries(p.alternatives).some(([uid, rows]) => uid.startsWith("curseforge:") || rows.some(r => r.uid.startsWith("curseforge:"))) ||
      p.findings.some(f => f.mods.some(id => id.startsWith("curseforge:"))) || p.external.some(e => e.by.startsWith("curseforge:"))) {
    throw new Error("CurseForge data cannot be saved into a generated pack under the default API terms. Use transient search/research/check_compatibility or a permitted manual installation route; existing files are unchanged.");
  }
}
export function savePack(p: Pack): Pack {
  assertPackPersistenceAllowed(p);
  p.updatedAt = new Date().toISOString();
  store().q("INSERT OR REPLACE INTO packs(id,name,game,json,updated) VALUES(?,?,?,?,?)").run(p.id, p.name, p.game, JSON.stringify(p), Date.now());
  return p;
}
export function loadPack(id: string): Pack {
  const r = store().q("SELECT json FROM packs WHERE id=?").get(id) as { json: string } | undefined;
  if (!r) throw new Error(`no pack "${id}"; use modpack with action "list" to see saved packs`);
  return JSON.parse(r.json) as Pack;
}
export function listPacks(): { id: string; name: string; game: string; mods: number; updated: string }[] {
  return (store().q("SELECT id,name,game,json,updated FROM packs ORDER BY updated DESC LIMIT 50").all() as { id: string; name: string; game: string; json: string; updated: number }[]).map((r) => ({ id: r.id, name: r.name, game: r.game, mods: (JSON.parse(r.json) as Pack).entries.length, updated: new Date(r.updated).toISOString() }));
}
/** Reproducible lockfile: same selection, same bytes. Volatile facts such as timestamps and scores are left out. */
export function lockfile(p: Pack): { json: string; sha256: string } {
  const body = {
    format: "mod-atlas-lock/1", name: p.name, game: p.game, gameVersion: p.gameVersion, loader: p.loader, loaderVersion: p.loaderVersion,
    mods: p.entries.map((e, i) => ({ order: i + 1, uid: e.uid, name: e.name, version: e.version.version, versionId: e.version.id, role: e.role, requires: [...e.dependsOn].sort(), url: e.url, ...(e.version.file ? { file: { name: e.version.file.filename, url: e.version.file.url, size: e.version.file.size, hashes: e.version.file.hashes } } : {}), ...(e.modIds?.length ? { modIds: e.modIds } : {}), ...(e.maps?.length ? { maps: e.maps } : {}) })),
  };
  const sha256 = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  return { json: JSON.stringify({ ...body, integrity: `sha256-${sha256}` }, null, 2) + "\n", sha256 };
}
