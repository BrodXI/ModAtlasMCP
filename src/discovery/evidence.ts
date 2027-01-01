import type { ModRecord } from "../types.ts";
import { splitName, words } from "../util/text.ts";
import { abbreviates, nameAndAuthor } from "./names.ts";

export const authorId = (s: string | null): string => (s ?? "").normalize("NFKC").trim().toLowerCase();
/** "More Company" is "MoreCompany", and "(JEI)" adds nothing to "Just Enough Items". "Cool Mod (Fabric)" is not "Cool Mod". */
export const titleId = (name: string): string => words(name.replace(/\s*[[(]([A-Za-z0-9]{3,8})[\])]/g, (all, tag: string) => (abbreviates(tag, name.replace(all, ""), true) ? "" : all))).join("");
export function sourceKey(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash) return null;
    // An organization, forge homepage or arbitrary website is not a repository identity.
    if (!["github.com", "gitlab.com", "codeberg.org"].includes(u.hostname)) return null;
    const path = u.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
    if (!/^\/[\w.-]+\/[\w.-]+$/.test(path)) return null;
    return u.hostname + path.toLowerCase();
  } catch { return null; }
}
/** The declared repository, when its name is the mod's title. A repository holding several mods identifies none of them. */
export function projectRepo(m: Pick<ModRecord, "name" | "sourceUrl">): string | null {
  const key = sourceKey(m.sourceUrl);
  return key && titleId(key.slice(key.lastIndexOf("/") + 1)) === titleId(m.name) ? key : null;
}
/**
 * One team publishing on two sites often lists different members first and words the title differently, while the
 * page address and the one-line description are pasted across. Both together, word for word, identify the project.
 */
export function mirrorKey(m: Pick<ModRecord, "game" | "name" | "summary" | "extra">): string | null {
  const slug = typeof m.extra.slug === "string" ? m.extra.slug.toLowerCase() : "";
  const said = words(m.summary);
  // A short description ("Adds new guns to the game.") is one anybody could have written.
  return m.game && slug && said.length >= 12 && attributionSignal(m as ModRecord) !== "unofficial" ? JSON.stringify([m.game, slug, said.join(" ")]) : null;
}
export function mirrored(a: ModRecord, b: ModRecord): boolean {
  const x = sourceKey(a.sourceUrl), y = sourceKey(b.sourceUrl);
  return a.provider !== b.provider && mirrorKey(a) !== null && mirrorKey(a) === mirrorKey(b) && !(x && y && x !== y);
}
export function identityKey(m: ModRecord): string | null {
  const author = authorId(m.author), title = titleId(m.name);
  return m.game && author && title ? JSON.stringify([m.game, title, author]) : null;
}
export function identityEvidence(a: ModRecord, b: ModRecord): { same: string; strong: boolean; author: boolean } | null {
  if (a.game && b.game && a.game !== b.game) return null;
  const author = !!authorId(a.author) && authorId(a.author) === authorId(b.author);
  if (a.uid === b.uid) return { same: "identical provider project ID", strong: true, author };
  // A distinct native project ID can be a fork, port, or reupload. Preserve it.
  if (!author && mirrored(a, b)) return { same: "same page address and word-for-word description; the credited names differ", strong: true, author };
  if (a.provider === b.provider || !a.game || !b.game || titleId(a.name) !== titleId(b.name)) return null;
  // Sites spell one author differently and a repository is owned by an organisation, so the project's own
  // repository, declared by both and named like the mod, identifies it without the names agreeing.
  if (!author && projectRepo(a) !== null && projectRepo(a) === projectRepo(b)) return { same: "same title and source repository; the credited names differ", strong: true, author };
  if (!author) return null;
  // Most sites publish no repository, so a missing one is not evidence against; two different ones are.
  const x = sourceKey(a.sourceUrl), y = sourceKey(b.sourceUrl);
  if (x && y) return x === y ? { same: "same title, credited author and source repository", strong: true, author } : null;
  return { same: `same title and credited author (${b.author})`, strong: true, author };
}

/** Explicit self-description only; never treat names, age, similarity or popularity as proof of theft. */
export function attributionSignal(m: ModRecord): "unofficial" | "unverified" {
  const heading = (m.name + ". " + m.summary).slice(0,900);
  return /(?:\bunofficial[- ](?:port|version|reupload|fork|remake)\b|\b(?:this|an?) (?:is (?:an? )?)?re-?upload of\b|\[(?:unofficial|re-?upload)\])/i.test(heading) ? "unofficial" : "unverified";
}
export interface IntentEvidence { state: "declared" | "inferred" | "unknown" | "contradicted"; reason: string }
/** Only explicit project wording counts as a claim. No game-run or multiplayer verification is implied. */
export function fusionEvidence(m: ModRecord): IntentEvidence {
  const tags = m.tags.map((t) => t.trim().toLowerCase());
  const text = (m.summary + "\n" + (m.body ?? "").slice(0, 10000)).toLowerCase();
  const clauses = text.split(/[.!?;\n]+/);
  if (clauses.some((c) => /\bfusion\b/.test(c) && /\b(might|may|should|hope|todo|planned|untested|not tested|not sure|will soon)\b/.test(c)))
    return { state: "unknown", reason: "the listing qualifies or has not tested Fusion support" };
  for (const clause of clauses) {
    if (/\bfusion\b/.test(clause) && /\b(?:not (?:yet )?(?:fusion[- ])?(?:compatible|supported|synced|working|tested)|incompatible|unsupported|does(?:n.t| not) (?:work|sync|support)|no fusion support)\b/.test(clause))
      return { state: /not (?:yet )?tested/.test(clause) ? "unknown" : "contradicted", reason: "the project text cautions against assuming Fusion support" };
  }
  if (tags.some((s) => /^(fusion (compatible|supported|synced)|supports fusion)$/.test(s)) || /\b(?:supports (?:bonelab )?fusion|(?:compatible|works|syncs) with (?:bonelab )?fusion|fusion[- ](?:compatible|support(?:ed)?|synced))\b/.test(text))
    return { state: "declared", reason: "the listing explicitly claims Fusion support; no runtime verification" };
  if (tags.includes("fusion") || /\bfusion\b/.test(text)) return { state: "inferred", reason: "Fusion is mentioned, but compatibility is unconfirmed" };
  return { state: "unknown", reason: "no Fusion-specific compatibility evidence" };
}

const FUSION_FILLER = new Set(["bonelab", "bone", "lab", "mod", "the", "multiplayer", "framework"]);
/** The listing is Fusion itself ("Fusion", "BONELAB Fusion", "LabFusion"), so it owes no evidence of working with Fusion. */
export function isFusion(m: ModRecord): boolean {
  const left = words(splitName(m.name)).filter((w) => !FUSION_FILLER.has(w));
  return m.kind !== "cosmetic" && m.kind !== "map" && left.length === 1 && left[0] === "fusion";
}
/** "fusion maps" asks for things that work with Fusion; "Fusion" or "BONELAB Fusion by Lakatrazz" asks for Fusion. */
export function asksFusionSupport(query: string): boolean {
  const w = words(nameAndAuthor(query)?.name ?? query);
  return w.includes("fusion") && w.some((x) => x !== "fusion" && x !== "download" && x !== "latest" && !FUSION_FILLER.has(x));
}

export interface Focus { label: string; facet: RegExp[]; strong?: RegExp; anchor?: RegExp; sourceOnly?: RegExp; /** Replaces the text test where how a provider files the listing matters. */ judge?: (m: ModRecord) => number; }

/** A weapon named as such; in "gun sounds" or "weapon skins" the thing added is something else. */
const WEAPON = /\b(?:weapons?|guns?|firearms?|rifles?|pistols?|shotguns?|smgs?|launchers?|swords?|blades?|melee|armou?ry|arsenal)\b(?![\s-]+(?:sfx|sounds?|audio|skins?|textures?|icons?|wheel|inspector|stats?)\b)/i;
/** Somebody asking for guns does not want swords. */
const FIREARM = /\b(?:guns?|gunplay|firearms?|rifles?|pistols?|shotguns?|smgs?|revolvers?)\b(?![\s-]+(?:sfx|sounds?|audio|skins?|textures?|icons?|wheel|inspector|stats?)\b)/i;
/** Gadgets that are called guns and are not weapons. */
const TOOL_GUN = /\b(?:portal|spawn|build(?:ing)?|grappl(?:e|ing)|glue|gravity|paint(?:ing)?|teleport(?:er|ation)?)[\s-]*guns?\b/gi;
/** Filed under weapons, or said to add them, is evidence. A title that only contains the word is a weaker hint. */
function isWeapon(m: ModRecord, noun: RegExp = WEAPON): number {
  const real = (s: string): string => s.replace(TOOL_GUN, " ");
  const name = real(splitName(m.name)), summary = real(m.summary);
  const said = `${summary}\n${real((m.body ?? "").slice(0, 2000))}`;
  const guns = noun === FIREARM;
  // A weapon category does not say the weapons are guns, so for guns the words must say so too.
  // Named for a gadget gun and nothing else: filing it under weapons does not make it one.
  if (name !== splitName(m.name) && !noun.test(name)) return noun.test(summary.replace(/\bguns?\b/gi, " ")) ? 0.6 : 0.4;
  // A category shared with tools ("Armor, Tools, and Weapons") does not say which of them this is.
  if (m.tags.some((t) => !/\btools?\b/i.test(t) && (guns ? /\b(?:guns?|firearms?)\b/i : /\b(?:weapons?|guns?|firearms?|melee)\b/i).test(t))) return 1;
  if (guns && m.tags.some((t) => /\bweapons?\b/i.test(t)) && noun.test(`${name} ${summary}`)) return 1;
  if (/\b(?:adds?|adding|new|pack of|collection of)\b[^.!?\n]{0,60}/i.exec(said)?.[0].match(noun) || (guns ? /\b(?:guns?|firearms?)\s+(?:mod|pack)\b/i : /\b(?:weapons?|guns?|firearms?|melee)\s+(?:mod|pack)\b/i).test(said)) return 1;
  if (noun.test(name)) return 0.6;
  return noun.test(summary) ? 0.4 : 0;
}
export function searchFocus(query: string): Focus[] {
  const q = query.toLowerCase();
  const result: Focus[] = [];
  if (/flash[- ]?lights?|handheld torch/.test(q)) result.push({ label: "flashlight", facet: [/\b(?:flash[- ]?lights?|handheld torches|handheld torch|tactical light|weapon light|headlamps?)\b/i] });
  if (/\b(forest|woodland|woods)\b/.test(q) && /\b(dark|pitch[- ]black|blackout|unlit)\b/.test(q)) result.push({ label: "dark forest setting", anchor: /\b(forests?|woodlands?|woods)\b/i, facet: [/\b(forests?|woodlands?|woods)\b/i, /\b(dark(?:ness)?|pitch[- ]black|blackout|unlit|unilluminated)\b/i], strong: /\b(pitch[- ]black|unlit|no ambient light|complete darkness)\b/i });
  if (/\b(handl(?:ing|e)|gunplay)\b/.test(q) && /\b(weapons?|guns?|gunplay|firearms?)\b/.test(q)) result.push({ label: "weapon handling", facet: [/\b(gunplay|recoil|reloading|reload|jamming|(?:firearm|weapon|gun) (?:mechanics|handling))\b/i] });
  if (/\b(?:temperature|thermoregulation)\b/.test(q) && /\bsurvival\b/.test(q)) result.push({ label: "survival temperature", anchor: /\b(temperature|hypothermia|overheat(?:ing)?|frostbite|thermoregulation|body heat|freez(?:ing|e))\b/i, sourceOnly:/\b(?:library|technical core|API for)\b/i, facet: [/\b(temperature|hypothermia|overheat(?:ing)?|frostbite|thermoregulation|body heat|freez(?:ing|e))\b/i, /\b(players?|body|hypothermia|frostbite|hypothermic|temperature survival|temperature you (?:actually )?(?:feel|experience))\b/i] });
  if (/\babandoned villages?\b/.test(q)) result.push({ label: "abandoned village", anchor: /\b(villages?|settlements?)\b/i, facet: [/\b(villages?|settlements?)\b/i, /\b(abandoned|derelict|ruined|ruins|deserted|zombie villages?)\b/i] });
  // Weapons as the thing asked for ("Fusion weapons"), not as a qualifier ("weapon sounds") or something to avoid.
  if (!result.some((f) => f.label === "weapon handling") && /\b(?:weapons?|guns?|firearms?)(?:\s+(?:mods?|packs?))?\s*$/.test(q) && !/\b(?:no|not|without)\s+(?:\w+\s+)?(?:weapons?|guns?|firearms?)/.test(q)) {
    const guns = !/\bweapons?\b/.test(q);
    result.push({ label: guns ? "guns" : "weapons", facet: [guns ? FIREARM : WEAPON], judge: (m) => {
      const fit = isWeapon(m, guns ? FIREARM : WEAPON);
      // An armed character, or something that holds or carries weapons, is related to them without being one.
      if (!/\bnpcs?\b/.test(q) && (m.tags.some((t) => /\bnpcs?\b/i.test(t)) || /\barmed\b[^.!?]{0,30}\bnpcs?\b/i.test(m.summary))) return Math.min(fit, 0.4);
      if (!/\b(?:sling|holster|attachment)/.test(q) && /\b(?:slings?|holsters?|attachments?)\b/i.test(splitName(m.name))) return Math.min(fit, 0.6);
      return fit;
    } });
  }
  return result;
}
export function matchFocus(m: ModRecord, f: Focus): number {
  if (f.judge) return f.judge(m);
  const text = [m.name, m.summary, m.tags.join(" "), (m.body ?? "").slice(0, 10000)].join(" ");
  if (f.anchor && !f.anchor.test(text)) return 0;
  const matches = f.facet.filter((re) => re.test(text)).length;
  return matches / f.facet.length;
}
