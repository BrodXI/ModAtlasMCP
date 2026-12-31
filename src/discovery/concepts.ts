import { gameInText, type GameDef } from "../games.ts";
import { isStop, stem, stemmed, words } from "../util/text.ts";

/**
 * Gameplay concepts and the words mod authors actually use for them.
 * `on` are phrases in a request that switch the concept on; `terms` are what gets searched, strongest first.
 * The calling AI can pass its own concepts, which always take priority; this table is the floor, not the ceiling.
 */
interface Concept { on: string; terms: string }
const C: Record<string, Concept> = {
  flashlight: { on: "flashlight|flashlights|handheld torch|headlamp", terms: "flashlight|headlamp|handheld torch|weapon light|tactical light" },
  "forest map": { on: "forest|woodland|woods", terms: "forest|woodland|woods|forest map" },
  "low-light maps": { on: "pitch black|unlit|pitch dark|complete darkness", terms: "pitch black|unlit|complete darkness|dark forest|darkness" },
  "abandoned villages": { on: "abandoned village|deserted village|ruined settlement", terms: "abandoned village|zombie village|deserted village|ruined village|abandoned settlement|village ruins" },
  "Fusion multiplayer": { on: "fusion|fusion multiplayer", terms: "fusion|fusion compatible|fusion support|fusion synced" },
  "psychological horror": { on: "psychological|horror|terrifying|scary|terror|creepy|fear|frightening|dread|nightmare|unsettling|eerie", terms: "psychological horror|horror|sanity|insanity|scary|creepy|terrifying|fear|unsettling|jumpscare|nightmare|haunted|dread" },
  isolation: { on: "isolation|isolated|alone|separated|separation|lonely|solo|split up|being separated", terms: "isolation|alone|isolated|separated|lonely|solitude|lost|solo|walkie|abandoned" },
  "auditory hallucinations": { on: "hallucination|hallucinate|hearing things|fake sounds|voices|whispers|horror|terrifying|separated", terms: "hallucination|hallucinate|fake sound|phantom sound|whisper|voices|hear things|footsteps|ambient horror" },
  "voice mimicry": { on: "mimic|mimicry|imitate|fake voice|voice|horror|terrifying|separated|fake teammate", terms: "mimic|mimics voice|voice mimic|imitate|skinwalker|copies your voice|recorded voice|masked" },
  "fake teammates": { on: "fake teammate|impostor|imposter|doppelganger|pretend|teammates|separated|paranoia", terms: "doppelganger|impostor|imposter|disguise|disguised|pretend|masked|lookalike|clone|shapeshifter" },
  "stalking enemies": { on: "stalk|stalker|stalking|hunted|chased|followed|advanced monster|horror|separated", terms: "stalker|stalks|stalking|hunts|follows you|watches you|lurks|creeps|weeping angel|only moves when|slender" },
  "adaptive enemy AI": { on: "adaptive|smart ai|smarter|enemy ai|advanced monster|intelligent|tactical", terms: "enemy ai|smarter|adaptive|smart enemies|ai overhaul|ai behavior|behaviour|pathfinding|new enemy|new monster" },
  "new monsters": { on: "monster|monsters|creature|creatures|enemy|enemies|entity|entities", terms: "new monster|new enemy|monster|creature|entity|enemy|enemies|scp" },
  paranoia: { on: "paranoia|paranoid|distrust|trust no one|sanity|psychological|separated", terms: "paranoia|paranoid|sanity|insanity|fear|stress|watched" },
  "environmental horror": { on: "environmental horror|atmosphere|atmospheric|ambience|environmental|lighting|darkness|dark", terms: "atmosphere|atmospheric|ambience|ambient|darkness|darker|fog|lights flicker|flicker|power outage|blackout|facility|eclipse" },
  "dynamic encounters": { on: "dynamic|random event|events|encounter|encounters|unpredictable|emergent", terms: "random event|events|dynamic|encounter|random encounter|unpredictable|dynamic event" },
  "realistic NPC behaviour": { on: "npc|npcs|npc reaction|npc reactions|realistic reactions|reactions|civilians", terms: "npc|npc ai|npc behavior|reactions|combat ai|enemy ai|npc overhaul|bodyguard|soldier" },
  ragdolls: { on: "ragdoll|ragdolls|euphoria|physics|reactions", terms: "ragdoll|euphoria|active ragdoll|physics|stumble|death animation|death physics|hit reaction" },
  gore: { on: "gore|blood|dismemberment|brutal|violent|cinematic warfare", terms: "gore|blood|dismemberment|dismember|bleeding|wound|decal|gibs|brutal|execution" },
  "combat audio": { on: "audio|sound|sounds|gun sound|immersive audio|music", terms: "sound|gun sounds|audio|sound overhaul|gunshot|suppressed|voice lines|radio|sfx|music|ambience" },
  "weapon handling": { on: "weapon|weapons|gun|guns|gunplay|firearm|firearms|weapon handling|recoil|reload", terms: "weapon|gun|recoil|reload|firearm|gunplay|weapon handling|ammo|attachments|rifle|muzzle flash|bullet" },
  "tactical warfare": { on: "tactical|warfare|war|military|squad|soldier|cinematic warfare|milsim|combat", terms: "tactical|military|warfare|soldier|squad|army|battle|war|grenade|flashbang|combat|special forces|suppression" },
  cinematic: { on: "cinematic|film|movie|slow motion", terms: "cinematic|slow motion|slowmo|bullet time|camera|vfx|explosion|effects|particles" },
  temperature: { on: "temperature|cold|heat|hypothermia|freezing|warmth|winter|body temperature|thermoregulation|frostbite", terms: "temperature|body temperature|hypothermia|freezing|frostbite|warmth|thermometer|cold|insulation|heat|heater" },
  "winter weather": { on: "winter|snow|blizzard|ice|snowy|frozen|snow accumulation|arctic|frost", terms: "snow|winter|blizzard|snow accumulation|snowstorm|ice|frost|snowy|frozen|snow layers|christmas" },
  "weather and seasons": { on: "weather|season|seasons|climate|storm|rain|winter", terms: "weather|seasons|season|storm|climate|rain|wind|fog|dynamic weather" },
  "food and cooking": { on: "food|cooking|hunger|farming|diet|nutrition|thirst|meals|eat", terms: "food|cooking|hunger|nutrition|thirst|farming|crops|diet|meal|recipes|kitchen|canning|preserve|fishing" },
  survival: { on: "survival|survive|hardcore|harsh|realism", terms: "survival|hardcore|difficulty|harder|thirst|injury|scarcity|realistic|campfire" },
  scavenging: { on: "scavenge|scavenging|loot|looting|scrap|salvage", terms: "loot|scavenging|scavenge|scrap|salvage|containers|looting|dismantle|lootable|foraging" },
  realism: { on: "realism|realistic|authentic|believable", terms: "realistic|realism|authentic|overhaul|improved|physics" },
  immersion: { on: "immersion|immersive|atmosphere|atmospheric|ambient", terms: "immersive|immersion|atmosphere|ambient|ambience|sound physics|footprints|breath|particles|first person" },
  exploration: { on: "exploration|explore|adventure|structures|dungeon|dungeons|biomes|worldgen|discover", terms: "exploration|structures|biomes|dungeons|adventure|worldgen|terrain|caves|ruins|villages|map|compass|travel" },
  "persistent world": { on: "persistent|persistence|long term|progression|persistent gameplay|living world", terms: "persistent|progression|skills|traits|long term|respawn|journal|world events|save|economy" },
  "multiplayer and co-op": { on: "multiplayer|co-op|coop|friends|server|together", terms: "multiplayer|coop|co-op|server|faction|party|trade|safehouse|admin|sync" },
  performance: { on: "performance|fps|optimization|optimisation|lag|smooth|low end|stutter", terms: "performance|optimization|fps|optimize|memory|lag|render|culling|faster" },
  "quality of life": { on: "qol|quality of life|convenience|ui|inventory|interface", terms: "quality of life|qol|inventory|tooltip|interface|hud|sorting|convenience" },
  building: { on: "building|build|base building|construction|decoration|furniture|decorate", terms: "building|furniture|decoration|construction|blocks|carpentry|base building" },
  vehicles: { on: "vehicle|vehicles|car|cars|driving|trucks|train|aircraft", terms: "vehicle|car|truck|driving|trailer|motorcycle|aircraft|boat|train|sled" },
  magic: { on: "magic|spell|spells|wizard|sorcery|mage", terms: "magic|spell|spells|wizard|mage|enchant|ritual|sorcery" },
  "quests and story": { on: "quest|quests|story|narrative|lore|campaign", terms: "quest|story|lore|narrative|campaign|dialogue|npc|mission|journal" },
  stealth: { on: "stealth|sneak|sneaking|hide|hiding", terms: "stealth|sneak|hide|detection|crouch|silent|noise|concealment" },
  graphics: { on: "graphics|visual|visuals|textures|shaders|beautiful|lighting", terms: "graphics|visual|texture|shaders|lighting|weather visuals|lod|retexture" },
  animals: { on: "animal|animals|wildlife|hunting|pets", terms: "animals|wildlife|hunting|pets|wolf|bear|fur|leather|mobs" },
  "medical and injuries": { on: "medical|injury|injuries|wounds|sickness|disease|health", terms: "medical|injury|wound|disease|sickness|bandage|infection|first aid|medicine" },
  economy: { on: "economy|trading|shop|shops|money", terms: "economy|trading|shop|currency|market|money|merchant" },
};
/** The words that only name a theme, as opposed to the ways of getting there. */
export const themeWords = (name: string): string[] => C[name]?.on.split("|").flatMap(words) ?? [];
/** Tone the user can ask to keep out. Matching mods are penalised hard, with the reason shown. */
export const TONES: Record<string, { on: string; terms: string }> = {
  goofy: { on: "goofy|silly|meme|memes|joke|funny|comedic|comedy|cartoonish|cartoony", terms: "meme|memes|funny|goofy|silly|joke|lol|sus|among us|amogus|anime|vine boom|fart|dance|emote|fnaf|sonic|shrek|spongebob|skibidi|minion|peter griffin|freddy|pokemon|hatsune|miku|vtuber|hololive|gamer|bruh|cute|waifu|femboy" },
};

/** "FPS boost", "reduce lag": next to a performance word these say what to do about it, not a second subject. */
const PERFORMANCE_MODIFIERS = new Set("boost booster improve improvement increase gain higher more enhance fix reduce less".split(" ").map(stem));
const PERFORMANCE_WORDS = new Set("performance fps lag stutter framerate optimization optimisation".split(" ").map(stem));
function performanceModifiers(text: string): Set<string> {
  const s = words(text).map(stem), out = new Set<string>();
  /** In "jump boost lag" the boost belongs to the jump. */
  const owned = (i: number): boolean => { const w = s[i - 1]; return !!w && !isStop(w) && !PERFORMANCE_WORDS.has(w) && !PERFORMANCE_MODIFIERS.has(w); };
  s.forEach((w, i) => {
    if (!PERFORMANCE_WORDS.has(w)) return;
    if (PERFORMANCE_MODIFIERS.has(s[i - 1]!) && !owned(i - 1)) out.add(s[i - 1]!);
    if (PERFORMANCE_MODIFIERS.has(s[i + 1]!)) out.add(s[i + 1]!);
  });
  return out;
}

export interface Group {
  name: string;
  /** Stemmed terms with their weight; 1 = the user's own words. */
  terms: { t: string; raw: string; w: number; /** A single word taken from a longer phrase. */ part?: boolean }[];
  source: "request" | "expanded";
  weight: number;
}
export interface Parsed {
  game: GameDef | null;
  text: string;
  groups: Group[];
  /** Words to steer away from, with the phrase that asked for it. */
  avoid: { t: string; why: string }[];
}
const list = (s: string): string[] => s.split("|");
const term = (raw: string, w: number): Group["terms"][number] => ({ raw, t: words(raw).map(stem).join(" "), w });

/** "X without A", "minimal B content", "no C" -> the parts the user does not want. */
function negatives(text: string): { rest: string; neg: string[] } {
  const neg: string[] = [];
  const rest = text.replace(/\b(?:without|minimal|minimi[sz]e|avoid(?:ing)?|exclud(?:e|ing)|no|not|less|never|zero|free of|nothing)\s+(?:any\s+|too\s+much\s+)?((?:[\w-]+)(?:\s*(?:,|or|and|\/)\s*[\w-]+)*(?:\s+(?:content|stuff|mods?|humou?r))?)/gi, (_m, g: string) => {
    neg.push(g);
    return " ";
  });
  return { rest, neg };
}

/** "Build 42" and "B42" name a release of the game, not the activity of building. */
export function buildIn(query: string, game: GameDef | null): { version: string; matched: string } | null {
  if (game?.engine !== "zomboid") return null;
  const m = /\b(?:build\s*|b)(\d{2}(?:\.\d+)*)\b/i.exec(query);
  return m ? { version: m[1]!, matched: m[0] } : null;
}
export function parseRequest(query: string, game: GameDef | null, concepts: readonly string[] = [], expand = true): Parsed {
  let text = query;
  let g = game;
  const found = gameInText(query);
  if (found && (!g || g.key === found.game.key)) {
    g ??= found.game;
    text = text.replace(new RegExp(found.matched.split(" ").map((w) => w.replace(/[^\w]/g, "\\$&")).join("\\W+"), "i"), " ");
  }
  const build = buildIn(text, g);
  if (build) text = text.replace(build.matched, " ");
  const { rest, neg } = negatives(text);
  const vocab = new Set([...(g?.vocabulary ?? []), ...(g ? words(g.name) : [])].map(stem));
  const avoid: Parsed["avoid"] = [];
  for (const n of neg) {
    const s = stemmed(n);
    const tone = Object.entries(TONES).find(([, d]) => list(d.on).some((o) => s.includes(stemmed(o))));
    const terms = tone ? list(tone[1].terms) : words(n).filter((w) => !isStop(w));
    avoid.push(...terms.map((t) => ({ t: words(t).map(stem).join(" "), why: n.trim() })));
  }
  const groups: Group[] = [];
  for (const c of concepts) if (c.trim()) {
    const parts = words(c).filter((w) => !isStop(w) && !vocab.has(stem(w)));
    if (!parts.length) continue;
    // The phrase is worth more than its loose words, which are kept so near-misses still surface.
    const modifiers = performanceModifiers(c);
    groups.push({ name: c.trim(), source: "request", weight: 1, terms: [term(parts.join(" "), 1), ...(parts.length > 1 ? parts.filter((p) => !modifiers.has(stem(p))).map((p) => ({ ...term(p, 0.55), part: true })) : [])] });
  }
  const s = stemmed(rest);
  // A query that is exactly one concept's name means that concept, not everything its words touch.
  const only = Object.keys(C).find((n) => stemmed(n).trim() === s.trim());
  if (expand)
    for (const [name, c] of Object.entries(C)) {
      if (only && name !== only) continue;
      const hits = list(c.on).filter((o) => s.includes(stemmed(o)));
      const byCaller = groups.find((x) => stemmed(x.name).trim() === stemmed(name).trim() || list(c.on).some((o) => stemmed(x.name).trim() === stemmed(o).trim()));
      if (byCaller) {
        for (const t of list(c.terms)) if (!byCaller.terms.some((x) => x.t === term(t, 0).t)) byCaller.terms.push(term(t, 0.7));
        continue;
      }
      if (!hits.length) continue;
      // A trigger that is the concept itself, or one of its own terms, was asked for; the rest are associations.
      const direct = hits.some((h) => stemmed(name).includes(stemmed(h).trim()) || h === list(c.on)[0] || list(c.terms).some((t) => stemmed(t) === stemmed(h)));
      groups.push({ name, source: "expanded", weight: direct ? 1 : 0.6, terms: list(c.terms).map((t, i) => term(t, s.includes(stemmed(t)) ? 1 : 0.85 - Math.min(i, 8) * 0.04)) });
    }
  const covered = new Set(groups.flatMap((x) => x.terms.map((t) => t.t)));
  const triggers = new Set(Object.values(C).flatMap((c) => list(c.on).map((o) => stemmed(o).trim())));
  const modifiers = groups.some((x) => x.name === "performance") ? performanceModifiers(rest) : new Set<string>();
  // In "Fusion-compatible weapons" the second word says how Fusion matters, not what is wanted.
  if (groups.some((x) => x.name === "Fusion multiplayer")) for (const w of ["compatible", "compatibility", "support", "supported", "synced"]) covered.add(stem(w));
  for (const w of new Set(words(rest).filter((x) => !isStop(x)).map((x) => x))) {
    const t = stem(w);
    if (modifiers.has(t) || vocab.has(t) || covered.has(t) || (expand && triggers.has(t)) || /^\d+$/.test(w)) continue;
    groups.push({ name: w, source: "request", weight: groups.length ? 0.7 : 1, terms: [term(w, 1)] });
  }
  return { game: g, text: rest.replace(/\s+/g, " ").trim(), groups, avoid };
}
