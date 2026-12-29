import type { ProviderId } from "../types.ts";
import { ProviderError } from "../types.ts";
import type { GameDef } from "../games.ts";
import { loadConfig } from "../config.ts";
import { getCredential } from "../credentials.ts";
import type { Provider } from "./base.ts";
import { thunderstore } from "./thunderstore.ts";
import { modrinth } from "./modrinth.ts";
import { curseforge } from "./curseforge.ts";
import { nexus } from "./nexus.ts";
import { steam } from "./steam.ts";
import { modio } from "./modio.ts";
import { gamebanana } from "./gamebanana.ts";
import { moddb } from "./moddb.ts";
import { github } from "./github.ts";
import { gitlab } from "./gitlab.ts";
import { modworkshop } from "./modworkshop.ts";
import { gta5mods } from "./gta5mods.ts";

export const PROVIDERS: Record<ProviderId, Provider> = { thunderstore, modrinth, curseforge, nexus, steam, modio, gamebanana, moddb, github, gitlab, modworkshop, gta5mods };
export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

export function parseUid(uid: string): { provider: Provider; id: string } {
  const i = uid.indexOf(":");
  const p = PROVIDERS[uid.slice(0, i) as ProviderId];
  if (i < 1 || !p) throw new ProviderError("not_found", `"${uid}" is not a mod id; expected provider:id, for example modrinth:AANobbMI`);
  return { provider: p, id: uid.slice(i + 1) };
}
export const usable = (p: Provider): boolean => p.auth !== "required" || !!(p.credential && getCredential(p.credential));
/** Providers that carry this game, split into ones that can run and ones that cannot with the reason. */
export function providersFor(game: GameDef, only?: readonly string[]): { run: Provider[]; skipped: { provider: ProviderId; reason: string }[] } {
  const off = new Set(loadConfig().disabledProviders);
  const run: Provider[] = [], skipped: { provider: ProviderId; reason: string }[] = [];
  for (const p of Object.values(PROVIDERS)) {
    if (only?.length && !only.includes(p.id)) continue;
    if (!game.ids[p.id]) {
      if (only?.includes(p.id)) skipped.push({ provider: p.id, reason: "game not resolved on this provider; access may require a credential or a canonical game name" });
      continue;
    }
    if (off.has(p.id)) skipped.push({ provider: p.id, reason: "disabled in settings" });
    else if (!usable(p)) skipped.push({ provider: p.id, reason: `needs a credential (${p.credential})` });
    else run.push(p);
  }
  return { run, skipped };
}
