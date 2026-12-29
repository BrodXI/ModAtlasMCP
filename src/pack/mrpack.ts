import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { verdict } from "../analysis/compat.ts";
import { findGame } from "../games.ts";
import { modrinthByHash } from "../providers/modrinth.ts";
import type { VersionRecord } from "../types.ts";
import { declares } from "../discovery/rank.ts";
import { checkEntries, contentFolder, details, linkArchives, type BuildOptions } from "./build.ts";
import { MRPACK_HOSTS } from "./export.ts";
import { newPackId, savePack, type Pack, type PackEntry } from "./model.ts";

interface IndexFile { path: string; hashes: { sha1?: string; sha512?: string }; env?: { client?: string; server?: string }; downloads: string[]; fileSize: number }
export interface MrpackIndex { name: string; versionId: string; summary: string; gameVersion: string; loader: string | null; loaderVersion: string | null; files: IndexFile[]; overrides: string[]; problems: string[] }
const LOADERS: Record<string, string> = { "fabric-loader": "fabric", "quilt-loader": "quilt", forge: "forge", neoforge: "neoforge" };
const MAX_ZIP = 512e6, MAX_INDEX = 20e6;

/** Reads and validates a .mrpack. Throws only when it is not one; everything questionable is listed in `problems`. */
export function readMrpack(data: Uint8Array): MrpackIndex {
  const names: string[] = [];
  let zip: Record<string, Uint8Array>;
  // Only the index is unpacked. Overrides are listed by name, so a hostile archive cannot expand in memory.
  try { zip = unzipSync(data, { filter: (f) => { names.push(f.name); return f.name === "modrinth.index.json" && f.originalSize <= MAX_INDEX; } }); }
  catch { throw new Error("not a readable .mrpack archive"); }
  const raw = zip["modrinth.index.json"];
  if (!raw) throw new Error("not a .mrpack: modrinth.index.json is missing or too large");
  let j: Record<string, unknown>;
  try { j = JSON.parse(strFromU8(raw)) as Record<string, unknown>; } catch { throw new Error("modrinth.index.json is not valid JSON"); }
  if (j.formatVersion !== 1 || j.game !== "minecraft") throw new Error(`unsupported .mrpack: format ${String(j.formatVersion)}, game ${String(j.game)}`);
  const deps = (j.dependencies ?? {}) as Record<string, string>;
  if (typeof deps.minecraft !== "string") throw new Error("the .mrpack does not name a Minecraft version");
  const problems: string[] = [], seen = new Set<string>(), files: IndexFile[] = [];
  for (const f of Array.isArray(j.files) ? (j.files as IndexFile[]) : []) {
    const path = typeof f?.path === "string" ? f.path : "";
    // The specification forbids leaving the instance folder; such an entry is hostile or broken, so it is never used.
    if (!path || /^(?:[a-z]:|[\\/])|\\/i.test(path) || path.split("/").includes("..")) { problems.push(`unsafe path refused: ${path.slice(0, 120) || "(none)"}`); continue; }
    if (seen.has(path.toLowerCase())) { problems.push(`listed twice: ${path}`); continue; }
    seen.add(path.toLowerCase());
    if (!/^[0-9a-f]{128}$/i.test(f.hashes?.sha512 ?? "") || !/^[0-9a-f]{40}$/i.test(f.hashes?.sha1 ?? "")) { problems.push(`missing sha1 or sha512: ${path}`); continue; }
    const downloads = (Array.isArray(f.downloads) ? f.downloads : []).filter((u) => typeof u === "string" && URL.canParse(u) && new URL(u).protocol === "https:");
    if (!downloads.length) problems.push(`no https download: ${path}`);
    else if (!downloads.some((u) => MRPACK_HOSTS.has(new URL(u).hostname))) problems.push(`download host not allowed by the specification: ${path}`);
    files.push({ ...f, path, downloads });
  }
  const loaders = Object.keys(LOADERS).filter((k) => deps[k]);
  if (loaders.length > 1) problems.push(`names several loaders: ${loaders.join(", ")}`);
  const key = loaders[0];
  return {
    name: String(j.name ?? "Imported pack").slice(0, 80), versionId: String(j.versionId ?? ""), summary: String(j.summary ?? "").slice(0, 1500), gameVersion: deps.minecraft,
    loader: key ? LOADERS[key]! : null, loaderVersion: key ? deps[key]! : null, files, problems, overrides: names.filter((n) => /^(?:client-|server-)?overrides\/.*[^/]$/.test(n)),
  };
}
export const isMrpack = (source: string): boolean => /\.mrpack$/i.test(source.trim());

/** Turns a .mrpack file into a saved pack. Files are recognised by hash, so names in the archive are not trusted. */
export async function importMrpack(source: string, o: { signal?: AbortSignal; onProgress?: BuildOptions["onProgress"]; verify?: boolean } = {}): Promise<Pack> {
  const file = resolve(source.trim());
  if (statSync(file).size > MAX_ZIP) throw new Error("the .mrpack is larger than 512 MB");
  const ix = readMrpack(readFileSync(file));
  const ctx = o.signal ? { signal: o.signal } : {};
  const known: Record<string, VersionRecord & { uid: string }> = {};
  const hashes = ix.files.map((f) => f.hashes.sha512!.toLowerCase());
  for (let i = 0; i < hashes.length; i += 200) { Object.assign(known, await modrinthByHash(hashes.slice(i, i + 200), ctx)); o.onProgress?.("identifying files", Math.min(i + 200, hashes.length), hashes.length); }
  const mods = await details([...new Set(Object.values(known).map((v) => v.uid))], o.signal);
  const versions = new Map<string, VersionRecord>(), entries: PackEntry[] = [], external: Pack["external"] = [], changes: string[] = [];
  for (const f of ix.files) {
    const v = known[f.hashes.sha512!.toLowerCase()], m = v && mods.get(v.uid);
    if (!v || !m) { external.push({ by: "pack", name: f.path.split("/").pop()!, note: `not published on Modrinth; the pack downloads it from ${f.downloads[0] ? new URL(f.downloads[0]).hostname : "nowhere"}` }); continue; }
    if (versions.has(v.uid)) { changes.push(`${m.name} is in the archive more than once; kept ${versions.get(v.uid)!.version}`); continue; }
    versions.set(v.uid, v);
    const folder = contentFolder(v);
    entries.push({
      uid: v.uid, name: m.name, author: m.author, provider: "modrinth", url: m.url, kind: m.kind, role: "pick", category: "imported", dependsOn: [], requiredBy: [],
      version: { id: v.id, version: v.version, publishedAt: v.publishedAt, latest: false, file: v.files.find((x) => x.hashes.sha512 === f.hashes.sha512!.toLowerCase()) ?? null },
      clientSide: (f.env?.client as PackEntry["clientSide"]) ?? m.clientSide, serverSide: (f.env?.server as PackEntry["serverSide"]) ?? m.serverSide, score: null, confidence: null, reasons: [], ...(folder ? { folder } : {}),
    });
    if (v.gameVersions.length && !declares(v.gameVersions, ix.gameVersion)) changes.push(`${m.name} ${v.version} does not declare Minecraft ${ix.gameVersion}`);
  }
  // Each release's own requirements, checked against what the archive really contains.
  const by = new Map(entries.map((e) => [e.uid, e]));
  const absent: { by: string; uid: string }[] = [];
  for (const e of entries) for (const d of versions.get(e.uid)!.dependencies) {
    if (d.kind !== "required" || !d.uid) continue;
    const t = by.get(d.uid);
    if (t) { e.dependsOn.push(d.uid); t.requiredBy.push(e.uid); } else absent.push({ by: e.uid, uid: d.uid });
  }
  const names = await details([...new Set(absent.map((a) => a.uid))], o.signal);
  for (const a of absent) external.push({ by: a.by, name: names.get(a.uid)?.name ?? a.uid, note: "required but not in the archive" });
  if (ix.overrides.length) changes.push(`${ix.overrides.length} bundled override file(s) were not imported (${ix.overrides.slice(0, 3).join(", ")}${ix.overrides.length > 3 ? ", …" : ""}); keep the original archive for them`);
  changes.push(...ix.problems);
  const game = findGame("minecraft")!;
  const c = await checkEntries({ entries, versions, mods }, { game, gameVersion: ix.gameVersion, loader: ix.loader, loaderVersion: ix.loaderVersion, verify: o.verify !== false, ...ctx, ...(o.onProgress ? { onProgress: o.onProgress } : {}) });
  const now = new Date().toISOString();
  return savePack({
    id: newPackId(), name: ix.name, game: "minecraft", gameVersion: ix.gameVersion, loader: ix.loader, loaderVersion: ix.loaderVersion, experience: ix.summary || `Imported from ${file.split(/[\\/]/).pop()}`, createdAt: now, updatedAt: now,
    entries: linkArchives(entries, c.items), findings: c.findings, verdict: verdict(c.items, c.findings), changes, alternatives: {}, external, shortfall: null, exclude: [],
  });
}
