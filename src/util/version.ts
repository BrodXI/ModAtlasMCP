/**
 * Version handling for ecosystems that do not agree on what a version is:
 * Thunderstore (strict x.y.z), Fabric (semver predicates), Forge (Maven ranges), everything else (free text).
 */
type Part = number | string;
function parse(v: string): { nums: Part[]; pre: Part[] } {
  const s = v.trim().replace(/^[vV=]+(?=\d)/, "").split("+")[0]!;
  const dash = s.indexOf("-");
  const main = dash >= 0 ? s.slice(0, dash) : s;
  const pre = dash >= 0 ? s.slice(dash + 1) : "";
  const split = (x: string): Part[] => x.split(/[._\-]|(?<=\d)(?=[A-Za-z])|(?<=[A-Za-z])(?=\d)/).filter(Boolean).map((p) => (/^\d+$/.test(p) ? Number(p) : p.toLowerCase()));
  return { nums: split(main), pre: split(pre) };
}
function cmpParts(a: Part[], b: Part[], pad: boolean): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? (pad ? 0 : undefined), y = b[i] ?? (pad ? 0 : undefined);
    if (x === y) continue;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === "number" && typeof y === "number") return x < y ? -1 : 1;
    // A letter part (1.2b) counts as earlier than a number and later than nothing only when padded.
    if (typeof x === "number") return 1;
    if (typeof y === "number") return -1;
    return x < y ? -1 : 1;
  }
  return 0;
}
export function compareVersions(a: string, b: string): number {
  const x = parse(a), y = parse(b);
  const c = cmpParts(x.nums, y.nums, true);
  if (c) return c;
  if (!x.pre.length && !y.pre.length) return 0;
  if (!x.pre.length) return 1;
  if (!y.pre.length) return -1;
  return cmpParts(x.pre, y.pre, false);
}

function bump(v: string, i: number): string {
  const n = parse(v).nums.filter((p): p is number => typeof p === "number").slice(0, i + 1);
  while (n.length <= i) n.push(0);
  n[i] = n[i]! + 1;
  return n.join(".") + "-0"; // "-0" keeps pre-releases of the next line out of the range
}
function comparator(v: string, c: string): boolean | null {
  const m = /^(>=|<=|>|<|=|~|\^)?\s*(.+)$/.exec(c.trim());
  if (!m) return null;
  const op = m[1] ?? "", rhs = m[2]!.trim();
  if (rhs === "*" || rhs.toLowerCase() === "x") return true;
  if (!/\d/.test(rhs)) return null;
  const x = /^(\d+(?:\.\d+)*)\.[xX*]/.exec(rhs);
  if (x) {
    const depth = x[1]!.split(".").length - 1;
    const lo = compareVersions(v, x[1]! + "-0") >= 0, hi = compareVersions(v, bump(x[1]!, depth)) < 0;
    if (op === "" || op === "=" || op === "~" || op === "^") return lo && hi;
    if (op === ">=") return lo;
    if (op === "<") return !lo;
    return op === ">" ? !hi : hi;
  }
  const d = compareVersions(v, rhs);
  switch (op) {
    case ">=": return d >= 0;
    case "<=": return d <= 0;
    case ">": return d > 0;
    case "<": return d < 0;
    case "~": return d >= 0 && compareVersions(v, bump(rhs, 1)) < 0;
    case "^": return d >= 0 && compareVersions(v, bump(rhs, 0)) < 0;
    default: return d === 0;
  }
}
/**
 * Does `version` satisfy `range`? Accepts npm/Fabric style ("&gt;=1.2 &lt;2", "~1.21.1", "1.21.x", "a || b")
 * and Maven style ("[1.20,1.21)", "[1.0,)"). Returns null when the range or version cannot be understood,
 * so callers can report "unknown" instead of guessing.
 */
export function satisfies(version: string, range: string | null | undefined): boolean | null {
  if (!range || range.trim() === "" || range.trim() === "*") return true;
  if (/\$\{|^@/.test(version) || !/\d/.test(version)) return null; // unexpanded build placeholder
  const r = range.trim();
  if (/^[[(]/.test(r)) {
    const parts = r.match(/[[(][^\])]*[\])]/g);
    if (!parts) return null;
    return parts.some((p) => {
      const inner = p.slice(1, -1);
      if (!inner.includes(",")) return compareVersions(version, inner) === 0;
      const [lo, hi] = inner.split(",").map((s) => s.trim());
      if (lo && (p[0] === "[" ? compareVersions(version, lo) < 0 : compareVersions(version, lo) <= 0)) return false;
      if (hi && (p.at(-1) === "]" ? compareVersions(version, hi) > 0 : compareVersions(version, hi) >= 0)) return false;
      return true;
    });
  }
  let unknown = false;
  for (const alt of r.split("||")) {
    let ok = true;
    for (const c of alt.trim().replace(/(>=|<=|>|<|=|~|\^)\s+/g, "$1").split(/[\s,]+/).filter(Boolean)) {
      const res = comparator(version, c);
      if (res === null) unknown = true;
      if (res !== true) { ok = false; break; }
    }
    if (ok) return true;
  }
  return unknown ? null : false;
}
