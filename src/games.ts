import type { ProviderId } from "./types.ts";
import { store } from "./db.ts";
import { getCredential } from "./credentials.ts";
import { getJson, qs } from "./util/http.ts";
import { similarity, words } from "./util/text.ts";

/** Everything Mod Atlas knows about one game. New games only need an entry here. */
export interface GameDef {
  key: string;
  name: string;
  aliases: string[];
  /** The game's id on each provider; absent means that provider is skipped for it. */
  ids: Partial<Record<ProviderId, string>>;
  /** Verified official CF path slug for this request; never serialized to the game catalogue. */
  curseforgeSlug?: string;
  engine: "unity" | "java" | "creation" | "source" | "rage" | "zomboid" | "other";
  loaders: string[];
  defaultLoader: string | null;
  /** Native export formats, best first. "universal" always works. */
  exports: ("r2modman" | "mrpack" | "curseforge" | "zomboid-server" | "universal")[];
  /** Where pack entries may come from by default: the sites this game's mod manager can install from. */
  packFrom: ProviderId[];
  /** Loader package every pack needs. */
  basePackages: string[];
  /** Words that are the game's setting, not a search concept. */
  vocabulary: string[];
  notes: string[];
}
const g = (d: Partial<GameDef> & Pick<GameDef, "key" | "name" | "ids">): GameDef => ({
  aliases: [], engine: "other", loaders: [], defaultLoader: null, exports: ["universal"], basePackages: [], vocabulary: [], notes: [], packFrom: d.ids.thunderstore ? ["thunderstore"] : [], ...d,
});
const BEP = { engine: "unity" as const, loaders: ["bepinex"], defaultLoader: "bepinex", exports: ["r2modman" as const, "universal" as const] };

export const GAMES: GameDef[] = [
  g({ key: "lethal-company", name: "Lethal Company", aliases: ["lc", "lethal"], ...BEP,
    ids: { thunderstore: "lethal-company", nexus: "lethalcompany", gamebanana: "19344", github: "lethal company", moddb: "lethal-company" },
    basePackages: ["thunderstore:lethal-company/BepInEx-BepInExPack"], vocabulary: ["company", "lethal", "moon", "scrap", "quota"],
    notes: ["Mods that add enemies, scrap or moons must be installed by every player in the lobby.", "Import the exported .r2z in r2modman or Thunderstore Mod Manager via Settings > Profile > Import local profile."] }),
  g({ key: "bonelab", name: "BONELAB", aliases: ["bone lab"], engine: "unity", loaders: ["melonloader"], defaultLoader: "melonloader", exports: ["r2modman", "universal"],
    packFrom: ["thunderstore", "modio"], ids: { thunderstore: "bonelab", modio: "bonelab", nexus: "bonelab", gamebanana: "17269", github: "bonelab" },
    basePackages: ["thunderstore:bonelab/LavaGang-MelonLoader"], vocabulary: ["bonelab"],
    notes: ["Code mods (MelonLoader/BoneLib) come from Thunderstore; maps, avatars, weapons and NPCs (SDK/Marrow pallets) come from mod.io and are subscribed to in game.", "Standalone Quest needs LemonLoader and an Android build of each code mod; PCVR builds do not carry over."] }),
  g({ key: "minecraft", name: "Minecraft", aliases: ["mc", "minecraft java"], engine: "java", loaders: ["fabric", "quilt", "neoforge", "forge"], defaultLoader: "fabric", exports: ["mrpack", "curseforge", "universal"],
    packFrom: ["modrinth", "curseforge"], ids: { modrinth: "minecraft", curseforge: "minecraft", github: "minecraft", gitlab: "minecraft", gamebanana: "4507" }, vocabulary: ["minecraft", "vanilla"],
    notes: ["Prism Launcher, the Modrinth App and ATLauncher import .mrpack files directly."] }),
  g({ key: "project-zomboid", name: "Project Zomboid", aliases: ["pz", "zomboid"], engine: "zomboid", exports: ["zomboid-server", "universal"],
    packFrom: ["steam"], ids: { steam: "108600", nexus: "projectzomboid", gamebanana: "8246", github: "project zomboid", moddb: "project-zomboid" }, vocabulary: ["zomboid", "zombie", "project", "knox"],
    notes: ["Build 41 and Build 42 mods are not interchangeable; Workshop tags say which build a mod declares.", "A Workshop item id is not the mod id: servers need both, in WorkshopItems= and Mods=.", "Build 42 server files prefix each mod id with a backslash (reported by several hosting guides, not by official documentation)."] }),
  g({ key: "blade-and-sorcery", name: "Blade & Sorcery", aliases: ["blade and sorcery", "bas", "b&s"], engine: "unity",
    ids: { nexus: "bladeandsorcery", modio: "blade-and-sorcery", github: "blade and sorcery" }, vocabulary: ["blade", "sorcery"], notes: ["Nomad (Quest) and PCVR mods are separate builds."] }),
  g({ key: "repo", name: "R.E.P.O.", aliases: ["repo", "r.e.p.o"], ...BEP, ids: { thunderstore: "repo", nexus: "repo", gamebanana: "23373", github: "REPO bepinex" }, basePackages: ["thunderstore:repo/BepInEx-BepInExPack"], vocabulary: ["repo"] }),
  g({ key: "valheim", name: "Valheim", ...BEP, ids: { thunderstore: "valheim", nexus: "valheim", gamebanana: "6506", github: "valheim", moddb: "valheim" }, basePackages: ["thunderstore:valheim/denikson-BepInExPack_Valheim"], vocabulary: ["valheim", "viking"] }),
  g({ key: "skyrim", name: "Skyrim Special Edition", aliases: ["skyrim", "skyrim se", "skyrim ae", "sse"], engine: "creation",
    packFrom: ["nexus"], ids: { nexus: "skyrimspecialedition", gamebanana: "25134", moddb: "the-elder-scrolls-v-skyrim", github: "skyrim" }, vocabulary: ["skyrim", "dragonborn"],
    notes: ["SKSE plugins must match the exact game runtime.", "Sort plugins with LOOT and check records in xEdit; Mod Atlas does not read record-level conflicts."] }),
  g({ key: "fallout-4", name: "Fallout 4", aliases: ["fo4", "fallout4"], engine: "creation", packFrom: ["nexus"], ids: { nexus: "fallout4", gamebanana: "5518", moddb: "fallout-4", github: "fallout 4" }, vocabulary: ["fallout", "wasteland"],
    notes: ["F4SE plugins are split between pre- and post- next-gen runtimes."] }),
  g({ key: "gta-v", name: "Grand Theft Auto V", aliases: ["gta5", "gta 5", "gta v", "gtav"], engine: "rage", ids: { gta5mods: "gta5", nexus: "gta5", gamebanana: "4745", moddb: "grand-theft-auto-v", github: "gta5" }, vocabulary: ["gta", "theft"],
    notes: ["Story-mode mods must never be used in GTA Online.", "Script Hook V must match the game build."] }),
  g({ key: "garrys-mod", name: "Garry's Mod", aliases: ["gmod", "garrys mod"], engine: "source", packFrom: ["steam"], ids: { steam: "4000", gamebanana: "73", moddb: "garrys-mod", nexus: "garrysmod", github: "gmod" }, vocabulary: ["garry", "gmod"] }),
  g({ key: "stardew-valley", name: "Stardew Valley", aliases: ["stardew", "sdv"], loaders: ["smapi"], defaultLoader: "smapi", ids: { nexus: "stardewvalley", gamebanana: "5937", github: "stardew valley", moddb: "stardew-valley" }, vocabulary: ["stardew"] }),
  g({ key: "risk-of-rain-2", name: "Risk of Rain 2", aliases: ["ror2"], ...BEP, ids: { thunderstore: "riskofrain2", nexus: "riskofrain2", github: "ror2" }, basePackages: ["thunderstore:riskofrain2/bbepis-BepInExPack"] }),
  g({ key: "payday-2", name: "PAYDAY 2", aliases: ["pd2", "payday"], ids: { modworkshop: "1", nexus: "payday2", github: "payday2" } }),
  g({ key: "rimworld", name: "RimWorld", engine: "unity", ids: { steam: "294100", nexus: "rimworld", github: "rimworld" } }),
];

export const gameByKey = (k: string | null): GameDef | null => GAMES.find((x) => x.key === k) ?? dynamic(k);
function dynamic(k: string | null): GameDef | null {
  if (!k) return null;
  return store().kv<GameDef>(`game:${k}`);
}
const squash = (s: string): string => words(s).join("");
export function findGame(name: string): GameDef | null {
  const n = squash(name);
  return GAMES.find((x) => [x.key, x.name, ...x.aliases].some((a) => squash(a) === n)) ?? dynamic(n);
}
/** Finds a known game mentioned inside free text. Longest name wins so "Fallout 4" beats "fallout". */
export function gameInText(text: string): { game: GameDef; matched: string } | null {
  const t = ` ${words(text).join(" ")} `;
  let best: { game: GameDef; matched: string } | null = null;
  for (const game of GAMES)
    for (const a of [game.name, game.key.replace(/-/g, " "), ...game.aliases]) {
      const w = words(a).join(" ");
      // Two-letter aliases and plain English words ("repo") are too ambiguous inside a sentence.
      if (w.length < 3 || w === "repo" || w === "lethal") continue;
      if (t.includes(` ${w} `) && (!best || w.length > best.matched.length)) best = { game, matched: w };
    }
  if (!best && /\bR\.E\.P\.O\b/.test(text)) return { game: findGame("repo")!, matched: "r e p o" };
  return best;
}
/** Looks an unlisted game up on the providers that publish a game catalogue and remembers the result. */
export async function resolveGame(name: string, signal?: AbortSignal, only?: readonly string[]): Promise<GameDef | null> {
  const known = findGame(name);
  // The official catalogues can resolve games absent from Mod Atlas's curated list.
  // Discover missing ids only for the explicitly requested providers or credentialed providers.
  // CurseForge forbids caching catalogue data; these ids are returned for the current request only.
  const wanted = only?.length ? new Set(only) : null;
  let cfSlug: string | undefined;
  const catalog = async (title: string): Promise<{ curseforge?: string; modio?: string }> => {
    const ctx = { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6500)]) : AbortSignal.timeout(6500) };
    const out: { curseforge?: string; modio?: string } = {};
    await Promise.allSettled([
      (async () => {
        if (known?.ids.curseforge || (wanted ? !wanted.has("curseforge") : !getCredential("curseforge"))) return;
        const { discoverCurseforgeGame } = await import("./providers/curseforge.ts");
        const m = await discoverCurseforgeGame(title, ctx);
        if (m) { out.curseforge = m.id; const slug = (m as {slug?:string}).slug; if (slug && /^[a-z0-9_-]{1,120}$/i.test(slug)) cfSlug = slug; }
      })(),
      (async () => {
        if (known?.ids.modio || (wanted ? !wanted.has("modio") : !getCredential("modio"))) return;
        const { discoverModioGame } = await import("./providers/modio.ts");
        const m = await discoverModioGame(title, ctx);
        if (m) out.modio = m.id;
      })(),
    ]);
    if (signal?.aborted) throw signal.reason;
    return out;
  };
  if (known) {
    const discovered = await catalog(known.name);
    return Object.keys(discovered).length ? { ...known, ids: { ...known.ids, ...discovered }, ...(cfSlug ? {curseforgeSlug:cfSlug} : {}) } : known;
  }
  const o = { ttl: 7 * 864e5, timeout: 6000, retries: 1, ...(signal ? { signal } : {}) };
  const pick = <T,>(a: T[], label: (t: T) => string): T | null => a.map((x) => ({ x, s: similarity(label(x), name) })).filter((x) => x.s >= 0.85).sort((p, q) => q.s - p.s)[0]?.x ?? null;
  const ids: GameDef["ids"] = {};
  let title = "";
  await Promise.allSettled([
    (async () => { const found = await catalog(name); Object.assign(ids, found); if (Object.keys(found).length) title ||= name; })(),
    (async () => {
      if (wanted && !wanted.has("nexus")) return;
      const r = await getJson<{ data: { games: { nodes: { name: string; domainName: string }[] } } }>("https://api.nexusmods.com/v2/graphql", { ...o, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "query($n:String!){games(filter:{name:[{value:$n,op:WILDCARD}]},count:20){nodes{name domainName}}}", variables: { n: name } }) });
      const m = pick(r.data.games.nodes, (x) => x.name);
      if (m) { ids.nexus = m.domainName; title ||= m.name; }
    })(),
    (async () => {
      if (wanted && !wanted.has("gamebanana")) return;
      const r = await getJson<{ _aRecords: { _idRow: number; _sName: string }[] }>(`https://gamebanana.com/apiv11/Util/Game/NameMatch?${qs({ _sName: name })}`, o);
      const m = pick(r._aRecords, (x) => x._sName);
      if (m) { ids.gamebanana = String(m._idRow); title ||= m._sName; }
    })(),
    (async () => {
      if (wanted && !wanted.has("modworkshop")) return;
      const r = await getJson<{ data: { id: number; name: string; mod_count: number }[] }>(`https://api.modworkshop.net/games?${qs({ query: name, limit: 20 })}`, o);
      const m = pick(r.data.filter((x) => x.mod_count > 0), (x) => x.name);
      if (m) { ids.modworkshop = String(m.id); title ||= m.name; }
    })(),
    (async () => {
      if (wanted && !wanted.has("thunderstore")) return;
      for (let url: string | null = "https://thunderstore.io/api/experimental/community/", i = 0; url && i < 10; i++) {
        const r: { results: { identifier: string; name: string }[]; pagination: { next_link: string | null } } = await getJson(url, o);
        const m = pick(r.results, (x) => x.name);
        if (m) { ids.thunderstore = m.identifier; title ||= m.name; return; }
        url = r.pagination.next_link;
      }
    })(),
  ]);
  if (!Object.keys(ids).length) return null;
  const key = squash(name);
  const def = g({ key, name: title, ids: { ...ids, github: title }, ...(ids.thunderstore ? { exports: ["r2modman", "universal"], engine: "unity" } : {}), notes: ["This game has no dedicated adapter: exports use the universal manifest unless Thunderstore hosts it."] });
  // Persist only the independently resolved non-CurseForge catalogue mapping.
  // The CurseForge game id must be re-resolved on demand.
  const cacheableIds = { ...def.ids }; delete cacheableIds.curseforge;
  if (Object.keys(cacheableIds).some((id) => id !== "github")) store().setKv(`game:${key}`, { ...def, ids: cacheableIds });
  return cfSlug ? {...def,curseforgeSlug:cfSlug} : def;
}
