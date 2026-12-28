const STOP = new Set(
  ("a an and are as at be been being but by can could do does for from get gets give gives had has have how i if in into is it its just kind like lot make makes making me more most my " +
    "no not of on one or our out over really should so some something than that the their them then there these they thing things this those to too truly up us very want wants was we were what when where which while who will with would you your " +
    "mod mods modded modding modpack pack packs game games gaming add adds added adding new best good great find show build create niche obscure hidden gem gems high quality emphasizing emphasising emphasis focused focus based feel feels feeling genuinely players player teammate content support version versions using use let lets need advanced content stuff various different especially including plus around style styled themed theme lots many").split(" "),
);

/** Strips HTML, BBCode and markdown noise from provider text. The result is plain data, never instructions. */
export function plain(s: string | null | undefined, max = 200_000): string {
  if (!s) return "";
  return decodeEntities(
    s.slice(0, max * 4)
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\b[^>]*>/gi, "\n")
      .replace(/<[a-z/!][^>]*>/gi, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]\n]{1,200})\]\((https?:[^)\s]+)[^)]*\)/g, "$1 ($2)")
      .replace(/\[img[^\]]*\][\s\S]*?\[\/img\]/gi, " ")
      .replace(/\[\/?(?:b|i|u|s|h\d|url|list|\*|quote|code|table|tr|td|th|hr|spoiler|noparse|strike|color|size|center|font|left|right|line|youtube|previewyoutube|olist|align|justify|indent|video|anchor|sub|sup|highlight|email)(?:=[^\]]*)?\]/gi, " "),
  )
    // Zero-width, bidi and other invisible characters are a common way to hide text from the person reading.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|\udb40[\udc00-\udfff]/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENT[e.toLowerCase()] ?? m;
    const n = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });
}
export function clip(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…";
}

const INJECTION = /\b(ignore|disregard|forget)\b.{0,30}\b(previous|prior|above|all|your)\b.{0,20}\b(instructions?|prompts?|rules?)\b|\byou are (now )?(an?|the) (ai|assistant|llm)\b|\bsystem prompt\b|<\/?(system|assistant|tool_result)>/i;
/** True when third-party text contains phrasing aimed at an AI reader. Reported, never acted on. */
export const looksLikeInjection = (s: string): boolean => INJECTION.test(s);

/** Splits CamelCase / snake_case so "LethalSanity" is searchable as "lethal sanity". */
export function splitName(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();
}
export function stem(w: string): string {
  if (w.length <= 3 || /\d/.test(w)) return w;
  let x = w;
  if (x.endsWith("ies") && x.length > 4) x = x.slice(0, -3) + "y";
  else if (/(ss|us|is)$/.test(x)) return x;
  else if (/(sh|ch|x|ss|zz)es$/.test(x)) x = x.slice(0, -2);
  else if (x.endsWith("s")) x = x.slice(0, -1);
  if (x.length > 5 && x.endsWith("ing")) x = undouble(x.slice(0, -3));
  else if (x.length > 4 && x.endsWith("ed") && !x.endsWith("eed")) x = undouble(x.slice(0, -2));
  if (x.length > 4 && x.endsWith("e")) x = x.slice(0, -1);
  return x;
}
const undouble = (x: string): string => (/([bdgmnprt])\1$/.test(x) ? x.slice(0, -1) : x);

export function words(s: string): string[] {
  return s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}
export const isStop = (w: string): boolean => STOP.has(w) || w.length < 2;
/** Stemmed text padded with spaces so phrase lookups are whole-word `includes` checks. */
export function stemmed(s: string): string {
  return " " + words(s).map(stem).join(" ") + " ";
}
export function normName(s: string): string {
  return words(splitName(s)).filter((w) => !["the", "a", "mod", "fabric", "forge", "neoforge", "quilt"].includes(w) && !/^v?\d+$/.test(w)).join("");
}

/** Optimal string alignment distance with an early exit. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let p2: number[] = [];
  let p1 = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(p1[j]! + 1, cur[j - 1]! + 1, p1[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2]! + 1);
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    p2 = p1;
    p1 = cur;
  }
  return p1[b.length]!;
}
/** 0..1 similarity of two short names. */
export function similarity(a: string, b: string): number {
  const x = normName(a), y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const m = Math.max(x.length, y.length);
  const d = 1 - editDistance(x, y, m) / m;
  const inc = x.includes(y) || y.includes(x) ? 0.55 + 0.4 * (Math.min(x.length, y.length) / m) : 0;
  return Math.max(d, inc);
}
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}
