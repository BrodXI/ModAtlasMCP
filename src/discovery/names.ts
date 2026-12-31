import type { ModRecord } from "../types.ts";
import { isStop, normName, similarity, splitName, words } from "../util/text.ts";

/**
 * How well a listing's title answers a name somebody typed. Mod titles carry tags, acronyms and subtitles, so
 * "ArcCW" has to find "[ArcCW] Arctic's Customizable Weapons (Base)" and not "[ArcCW] Some Rifle Pack".
 */
export interface NameMatch {
  /** 0..1. 0.95 and above means the listing is what the name refers to; below that it only resembles it. */
  score: number;
  kind: "exact" | "title" | "acronym" | "framework" | "extension" | "similar";
}
export const NAMED = 0.95;
/** Words that mark a title as a translation of another mod. */
const TRANSLATION = /\b(?:translations?|locali[sz]ation|traduc\w*|traducci[oó]n|traduction|übersetzung|spolszczenie|polish|french|german|spanish|russian|chinese|japanese|korean|italian|portuguese|czech|turkish|deutsch|pt-?br)\b|перевод|汉化|翻译|한글/i;
const ADDON = /\b(?:add-?ons?|patch(?:es)?|fix(?:es)?|expansion|compendium|lite)\b/i;
/** "(RUS)", "[PL]", "-CHS-": a language code set apart from the title. */
const LANGUAGE_TAG = /(?:[[(]|(?<=^|\s)-)(?:rus?|ger|de|fre?|pl|es|esp|it|cn|chs|cht|jp|jpn|kr|tr|cz|ptbr|pt-br)(?:[\])]|-(?=\s|$))|\bRUS\b/i;
export const translated = (title: string): boolean => TRANSLATION.test(title) || LANGUAGE_TAG.test(title);
/** "SuperBLT 64-bit Beta" is SuperBLT: the tail names a build, not a different mod. */
const BUILD_TAIL = /(?:\s+(?:(?:32|64)[- ]?bit|x64|x86|beta|alpha))+$/i;
/** "Address Library for SKSE Plugins" and "Simple Trainer for GTA V" are the thing itself; the tail only says what runs it. */
const LOADER_TAIL = /\s+for\s+(?:(?:skse|f4se|nvse|sfse|obse)(?:64)?(?:\s+plugins)?|gta ?(?:v|5)|skyrim(?: se)?|fallout ?4)$/i;

const compact = (s: string): string => words(s).join("");
/** Words that say "this is the thing itself" when nothing else is left of a title. */
const ROOT = new Set(["base", "framework", "core", "library", "lib"]);
const FILLER = new Set([...ROOT, "weapon", "weapons", "swep", "sweps", "vehicle", "vehicles", "the", "a", "mod", "addon", "official", "main"]);

/** True when `tag` is built from the starts of the title's leading words: ArcCW = Arc(tic's) C(ustomizable) W(eapons). */
export function abbreviates(tag: string, title: string, whole = false): boolean {
  const t = compact(tag), w = words(title.replace(/['’]s\b/g, "")).filter((x) => !["the", "of", "and", "a"].includes(x));
  if (t.length < 3 || w.length < 2 || t === w[0]) return false;
  const go = (i: number, n: number): boolean => {
    if (i === t.length) return n >= w.length || (!whole && n >= 3);
    const x = w[n];
    if (!x) return false;
    for (let k = 1; k <= Math.min(x.length, t.length - i) && t[i + k - 1] === x[k - 1]; k++) if (go(i + k, n + 1)) return true;
    return false;
  };
  return go(0, 0);
}

export function matchName(m: Pick<ModRecord, "name" | "extra">, query: string): NameMatch {
  const q = compact(query), name = m.name;
  if (!q) return { score: 0, kind: "similar" };
  const slug = typeof m.extra.slug === "string" ? m.extra.slug : null;
  if (compact(name) === q || (slug && compact(slug) === q)) return { score: 1, kind: "exact" };
  // A translation of the mod asked for is not that mod, however its title is punctuated.
  if (translated(name) && !translated(query) && compact(name).includes(q)) return { score: 0.77, kind: "extension" };
  // "(SKSE64)" and "-CBBE-" are both a title naming its own short form.
  const tags = [...name.matchAll(/[[(【]([^\])】]+)[\])】]|(?<=^|\s)-([A-Za-z0-9]{3,8})-(?=\s|$)/g)].map((x) => (x[1] ?? x[2])!);
  const bare = name.replace(/[[(【][^\])】]*[\])】]|(?<=^|\s)-[A-Za-z0-9]{3,8}-(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
  if (bare && compact(bare) === q) return { score: 0.99, kind: "title" };
  // "Frostfall - Hypothermia Camping Survival" is what someone typing "frostfall" means.
  const head = bare.split(/\s+[-–—|+]\s+|:\s+/)[0]!;
  const subtitled = head !== bare && compact(head) === q;
  // A subtitle that says it is an add-on ("- Addon Compendium", "- Plank Expansion") is believed.
  if (subtitled && ADDON.test(bare.slice(head.length)) && !ADDON.test(query)) return { score: 0.77, kind: "extension" };
  if (subtitled) return { score: 0.98, kind: "title" };
  // "Unofficial Skyrim Special Edition Patch - USSEP": the title gives its own initials.
  const last = bare.split(/\s+[-–—|]\s+/);
  if (last.length > 1 && compact(last.at(-1)!) === q && abbreviates(query, last.slice(0, -1).join(" "))) return { score: 0.98, kind: "acronym" };
  if (LOADER_TAIL.test(bare) && compact(bare.replace(LOADER_TAIL, "")) === q) return { score: 0.96, kind: "framework" };
  if (BUILD_TAIL.test(bare) && compact(bare.replace(BUILD_TAIL, "")) === q) return { score: 0.97, kind: "title" };
  const tagged = tags.some((t) => compact(t) === q), qw = words(query);
  // "Menyoo 2.0 (Enhanced & Legacy)": a version is not part of the name.
  if (compact(head.replace(/\s+(?:v\d+|v?\d+(?:\.\d+)+)\w*\s*$/i, "")) === q) return { score: 0.97, kind: "title" };
  // "SKSE" for the tag "SKSE64": the digits name the build.
  if ((tagged || tags.some((t) => compact(t).replace(/(?:64|32)$/, "") === q)) && abbreviates(query, bare)) return { score: 0.98, kind: "acronym" };
  // Without the tag, initials prove little: the query has to look like an acronym and use up the whole title.
  if (/[A-Z].*[A-Z]/.test(query) && qw.length === 1 && abbreviates(query, bare, true)) return { score: 0.9, kind: "acronym" };
  const all = words(splitName(name).toLowerCase()), own = words(name);
  const starts = qw.every((w, i) => own[i] === w);
  const rest = starts ? own.slice(qw.length) : tagged ? words(name.replace(/[[\]()【】]/g, " ")).filter((w) => !qw.includes(w)) : null;
  if (rest?.length && rest.every((w) => FILLER.has(w)) && rest.some((w) => ROOT.has(w))) return { score: 0.96, kind: "framework" };
  // A provider may know better than the title, for example because other items list this one as required.
  if ((tagged || starts) && m.extra.role === "framework") return { score: 0.96, kind: "framework" };
  const sim = Math.max(similarity(name, query), bare !== name ? similarity(bare, query) * 0.99 : 0, head !== bare ? similarity(head, query) * 0.99 : 0, slug ? similarity(slug, query) : 0);
  // The name plus something else is usually an add-on. However close the spelling, that is not the mod asked for.
  if (tagged || starts || (qw.length === 1 && q.length > 3 && all.includes(q))) return { score: Math.min(0.77, Math.max(0.6, sim)), kind: "extension" };
  // normName drops loader words and numbers, so equal here is still close but not certain.
  return { score: Math.min(normName(name) === normName(query) ? 0.96 : 0.94, sim), kind: "similar" };
}

const people = (s: string | null): string[] => (s ?? "").split(/,|&|\/|\bet al\b\.?|\band\b/i).map(compact).filter((x) => x.length > 1);
/**
 * "SKSE - Safeguard" is filed under initials that many other titles use too, so it is one more add-on.
 * "MINERVA - Metastasis" has its name to itself, and a long subtitle describes the mod rather than adding to it.
 */
export function filedUnder(name: string, query: string, others: readonly string[]): boolean {
  if (!/^[A-Z0-9]{3,8}$/.test(query.trim())) return false;
  const head = (n: string): string => n.split(/\s+[-–—|+]\s+|:\s+/)[0]!;
  const tail = name.slice(head(name).length);
  if (head(name) === name || compact(head(name)) !== compact(query) || words(tail).length >= 3 || abbreviates(query, tail)) return false;
  const q = query.trim().toLowerCase();
  return new Set(others.filter((n) => words(n).includes(q) && compact(head(n)) !== q)).size >= 3;
}
export const sameAuthor = (a: string | null, b: string | null): boolean => { const y = people(b); return people(a).some((x) => y.includes(x)); };

/** "Sodium by jellysquid3" read as a name and an author. The whole text stays the first reading: "Death by Daylight" is a name. */
export function nameAndAuthor(query: string): { name: string; author: string } | null {
  const m = /^\s*(.{2,}?)\s+by\s+([^\s].{1,60}?)\s*$/i.exec(query);
  return m && words(m[1]!).some((w) => !isStop(w)) ? { name: m[1]!, author: m[2]! } : null;
}
export interface Named extends NameMatch { /** The author asked for, and whether this listing credits them. */ author?: { wanted: string; ok: boolean } }
/** Best reading of the query for this listing, with the author taken into account where the query names one. */
export function matchListing(m: Pick<ModRecord, "name" | "extra" | "author">, query: string): Named {
  const whole = matchName(m, query), by = nameAndAuthor(query);
  if (by && whole.score < NAMED) {
    const part = matchName(m, by.name), ok = sameAuthor(m.author, by.author);
    // A name that fits with somebody else's credit is reported, not promoted.
    if (part.score > whole.score) return { ...part, score: ok ? part.score : Math.min(0.85, part.score * 0.88), author: { wanted: by.author, ok } };
  }
  if (!by && whole.score < NAMED && m.author) {
    // "jellysquid3 sodium": the listing's own author is one end of the query.
    const q = words(query), a = words(m.author), left = q.slice(0, a.length).join() === a.join() ? q.slice(a.length) : q.slice(-a.length).join() === a.join() ? q.slice(0, -a.length) : null;
    if (left?.length && a.length) { const part = matchName(m, left.join(" ")); if (part.score > whole.score) return { ...part, author: { wanted: m.author, ok: true } }; }
  }
  return whole;
}
