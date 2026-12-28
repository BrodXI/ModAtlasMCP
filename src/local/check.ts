import type { Installed, Setup } from "./scan.ts";
import { sha } from "./scan.ts";
import type { Item } from "../analysis/compat.ts";
import { analyse, type Finding } from "../analysis/compat.ts";
import { record } from "../providers/base.ts";
import { PROVIDERS, parseUid } from "../providers/index.ts";
import { gameByKey } from "../games.ts";
import { store } from "../db.ts";
import { rawFetch, readCapped } from "../util/http.ts";
import { mapPool } from "../util/pool.ts";
import { compareVersions } from "../util/version.ts";

/** Compatibility findings for mods already on disk. */
export function auditInstalled(s: Setup, mods: readonly Installed[]): Finding[] {
  const game = gameByKey(s.game);
  if (!game) return [];
  const items = mods.filter((m) => m.enabled).map((m, i): Item => {
    const known = m.uid ? store().getMod(m.uid) : null;
    const mod = { ...(known ?? record({ provider: "github", id: `local-${i}`, game: s.game, name: m.name, url: m.path })), uid: m.uid ?? `local:${i}`, name: m.name };
    return { uid: mod.uid, mod, version: null, artifact: m.artifact };
  });
  return analyse(items, { game, gameVersion: s.gameVersion, loader: s.game === "minecraft" ? s.loader : null });
}
export interface Update { name: string; installed: string | null; latest: string; url: string }
/** Read-only update check. Minecraft jars are identified by hash, so renamed files still match. */
export async function checkUpdates(s: Setup, mods: readonly Installed[], signal?: AbortSignal): Promise<{ updates: Update[]; deprecated: string[]; unknown: number }> {
  const updates: Update[] = [], deprecated: string[] = [];
  let unknown = 0;
  if (s.game === "minecraft") {
    const hashes = new Map((await mapPool(mods.filter((m) => m.path.includes(".jar")), 4, async (m) => [await sha(m.path, "sha512"), m] as const)));
    if (!hashes.size) return { updates, deprecated, unknown };
    const post = async <T,>(path: string, body: object): Promise<T> => JSON.parse(Buffer.from(await readCapped(await rawFetch(`https://api.modrinth.com/v2/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }), 20e6)).toString()) as T;
    type V = Record<string, { id: string; project_id: string; version_number: string }>;
    const cur = await post<V>("version_files", { hashes: [...hashes.keys()], algorithm: "sha512" });
    const next = s.loader && s.gameVersion ? await post<V>("version_files/update", { hashes: [...hashes.keys()], algorithm: "sha512", loaders: [s.loader], game_versions: [s.gameVersion] }) : {};
    for (const [h, m] of hashes) {
      if (!cur[h]) { unknown++; continue; }
      m.uid = `modrinth:${cur[h].project_id}`;
      if (next[h] && next[h].id !== cur[h].id) updates.push({ name: m.name, installed: cur[h].version_number, latest: next[h].version_number, url: `https://modrinth.com/mod/${cur[h].project_id}/version/${next[h].id}` });
    }
    return { updates, deprecated, unknown };
  }
  await mapPool(mods.filter((m) => { if (!m.uid) unknown++; return !!m.uid; }), 6, async (m) => {
    try {
      const { provider, id } = parseUid(m.uid!);
      const v = (await PROVIDERS[provider.id].versions(id, signal ? { signal } : {}))[0];
      const rec = store().getMod(m.uid!);
      if (rec?.deprecated) deprecated.push(m.name);
      if (v && m.version && compareVersions(v.version, m.version) > 0) updates.push({ name: m.name, installed: m.version, latest: v.version, url: rec?.url ?? "" });
    } catch { unknown++; }
  });
  return { updates, deprecated, unknown };
}
