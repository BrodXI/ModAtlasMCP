/**
 * Imports r2modman, Thunderstore Mod Manager and Gale profiles: an .r2z file or a shared profile code.
 * Format as read from r2modmanPlus and Gale (export.r2x inside a ZIP; codes are that ZIP in base64).
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { parse as parseYaml } from "yaml";
import { findGame, GAMES, type GameDef } from "../games.ts";
import { store } from "../db.ts";
import { syncCatalogue, syncState, BASE } from "../providers/thunderstore-catalogue.ts";
import { getText } from "../util/http.ts";
import { ProviderError } from "../types.ts";
import type { ImportOptions, Importer } from "./import.ts";
import { loadOrder } from "./solver.ts";
import { newPackId, savePack, type Pack, type PackEntry } from "./model.ts";

const CODE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** "valheim:<code or path>" names the game when the profile does not. */
const split = (source: string): { community: string | null; rest: string } => {
  const m = /^([a-z0-9-]{2,}):(.+)$/s.exec(source);
  return m && !/^https?$/i.test(m[1]!) ? { community: m[1]!.toLowerCase(), rest: m[2]!.trim() } : { community: null, rest: source };
};

export interface Profile { name: string; community: string | null; mods: { name: string; version: string; enabled: boolean }[] }

export function parseProfile(zip: Uint8Array): Profile {
  let text: string;
  try {
    // Only the manifest is unpacked; the config files a profile carries are never written anywhere.
    const f = unzipSync(zip, { filter: (e) => e.name === "export.r2x" && e.originalSize < 4e6 })["export.r2x"];
    if (!f) throw new Error();
    text = strFromU8(f);
  } catch { throw new Error("not a mod manager profile: no readable export.r2x inside"); }
  const y = parseYaml(text, { maxAliasCount: 0 }) as { profileName?: unknown; community?: unknown; mods?: unknown } | null;
  if (!y || !Array.isArray(y.mods) || y.mods.length > 2000) throw new Error("export.r2x has no readable mod list");
  const mods = (y.mods as { name?: unknown; version?: unknown; versionNumber?: unknown; enabled?: unknown }[]).map((m) => {
    const v = (m?.version ?? m?.versionNumber) as { major?: unknown; minor?: unknown; patch?: unknown } | undefined;
    if (typeof m?.name !== "string" || !v || ![v.major, v.minor, v.patch].every((n) => Number.isInteger(n))) throw new Error("export.r2x has a mod without a name and version");
    return { name: m.name, version: `${v.major}.${v.minor}.${v.patch}`, enabled: m.enabled !== false };
  });
  return { name: typeof y.profileName === "string" ? y.profileName.slice(0, 80) : "Imported profile", community: typeof y.community === "string" ? y.community : null, mods };
}

async function read(rest: string, signal?: AbortSignal): Promise<Uint8Array> {
  if (CODE.test(rest)) {
    const r = await getText(`${BASE}/api/experimental/legacyprofile/get/${rest}/`, { ttl: 0, maxBytes: 20e6, ...(signal ? { signal } : {}) });
    if (!r.text.startsWith("#r2modman")) throw new Error("that code does not hold a mod manager profile");
    return Buffer.from(r.text.slice("#r2modman".length).trim(), "base64");
  }
  if (!existsSync(rest) || !statSync(rest).isFile()) throw new Error(`no profile file at ${rest}`);
  if (statSync(rest).size > 100e6) throw new Error("profile file is implausibly large");
  return readFileSync(rest);
}

/** The game whose synced catalogue lists the most of the profile. A tie is reported, not guessed. */
function guessGame(p: Profile): GameDef {
  const scores = GAMES.filter((g) => g.ids.thunderstore && syncState(g.ids.thunderstore)).map((g) => ({ g, n: p.mods.filter((m) => store().getVersions(`thunderstore:${g.ids.thunderstore}/${m.name}`)).length }))
    .sort((a, b) => b.n - a.n);
  const [best, next] = scores;
  if (!best || best.n < Math.ceil(p.mods.length / 2) || next?.n === best.n) throw new Error("the profile does not say which game it is for; put the community first, as in lethal-company:<code or file>");
  return best.g;
}

async function run(source: string, o: ImportOptions): Promise<Pack> {
  const { community: named, rest } = split(source);
  const profile = parseProfile(await read(rest, o.signal));
  const community = named ?? profile.community;
  const game = community ? findGame(community) : guessGame(profile);
  if (!game?.ids.thunderstore) throw new ProviderError("unsupported", `${community} is not a Thunderstore game`);
  const c = game.ids.thunderstore;
  o.onProgress?.("reading the catalogue");
  await syncCatalogue(game, o.signal ? { signal: o.signal } : {});

  const changes: string[] = [], external: Pack["external"] = [];
  const found = new Map<string, PackEntry>();
  for (const m of profile.mods) {
    if (!m.enabled) { changes.push(`left out ${m.name} ${m.version}: disabled in the profile`); continue; }
    const uid = `thunderstore:${c}/${m.name}`;
    const all = store().getVersions(uid), v = all?.find((x) => x.version === m.version), mod = store().getMod(uid);
    // The exact version or nothing: a profile exists to reproduce what someone else runs.
    if (!v || !mod) { external.push({ by: "profile", name: `${m.name}-${m.version}`, note: mod ? "that version is no longer published" : `not in the ${c} catalogue` }); continue; }
    found.set(uid, {
      uid, name: mod.name, author: mod.author, provider: "thunderstore", url: mod.url, kind: mod.kind, role: game.basePackages.includes(uid) ? "base" : "pick", category: "profile",
      version: { id: v.id, version: v.version, publishedAt: v.publishedAt, file: v.files[0] ?? null, latest: all![0]!.id === v.id },
      dependsOn: v.dependencies.flatMap((d) => (d.uid ? [d.uid] : [])), requiredBy: [], clientSide: null, serverSide: null, score: null, confidence: null,
      reasons: mod.deprecated ? ["deprecated on Thunderstore"] : [],
    });
  }
  if (!found.size) throw new Error(`none of the profile's enabled mods are in the ${c} catalogue`);
  const findings: Pack["findings"] = [];
  for (const e of found.values()) {
    for (const d of e.dependsOn) {
      if (found.has(d)) found.get(d)!.requiredBy.push(e.uid);
      else findings.push({ level: "likely", type: "missing-dependency", mods: [e.uid], detail: `${e.name} declares ${d.slice(d.indexOf("/") + 1)}, which the profile does not enable`, evidence: e.url });
    }
    e.dependsOn = e.dependsOn.filter((d) => found.has(d));
  }
  for (const x of external) findings.push({ level: "unknown", type: "unavailable", mods: [], detail: `${x.name}: ${x.note}`, evidence: "catalogue" });
  const now = new Date().toISOString();
  return savePack({
    id: newPackId(), name: profile.name, game: game.key, gameVersion: null, loader: game.defaultLoader, loaderVersion: null, experience: "imported mod manager profile", createdAt: now, updatedAt: now,
    entries: loadOrder([...found.keys()], (u) => found.get(u)!.dependsOn).map((u) => found.get(u)!), findings,
    verdict: findings.length ? { level: findings.some((f) => f.level === "likely") ? "likely" : "unknown", summary: `${findings.length} item(s) to check; exact profile versions kept, files not inspected` } : { level: "unknown", summary: "exact profile versions kept; files not inspected (run audit)" },
    changes, alternatives: {}, external, shortfall: null, exclude: [],
  });
}

export const profileImporter: Importer = {
  label: "r2modman or Gale profile (.r2z path or code)",
  accepts: (source) => { const r = split(source).rest; return CODE.test(r) || /\.r2z$/i.test(r); },
  run,
};
