import type { GameDef } from "../games.ts";
import type { ModRecord } from "../types.ts";
import { asksFusionSupport, attributionSignal, isFusion, fusionEvidence, matchFocus, searchFocus, type Focus } from "./evidence.ts";
import type { Parsed } from "./concepts.ts";
import { splitName, stemmed } from "../util/text.ts";
import { compatibility, declares, targetName, type CompatState, type Want } from "./compat-state.ts";
export { declares };

export const WEIGHTS = { relevance: 30, compatibility: 20, implementation: 15, community: 10, maintenance: 10, originality: 10, performance: 5 };
export type Factor = keyof typeof WEIGHTS;
export interface Score {
  /** 0..100 ordering score. Unknown factors count as neutral, never as good. */
  total: number;
  /** null = no evidence. */
  factors: Record<Factor, number | null>;
  /** Share of the weight that rests on evidence. */
  confidence: "high" | "medium" | "low";
  reasons: string[];
  warnings: string[];
  matched: string[];
  /** Present when a game version or loader was asked about. */
  compatibility?: CompatState;
}
export interface RankContext {
  parsed: Parsed;
  game: GameDef | null;
  gameVersion: string | null;
  loader: string | null;
  novelty: number;
  adoption?: number;
  weights: Partial<Record<Factor, number>>;
  /** Inverse document frequency per stemmed term, from the candidate pool. */
  focus?: Focus[];
  idf: Map<string, number>;
  /** Provider answers about one release supporting both constraints, by uid. */
  verified?: ReadonlyMap<string, boolean>;
}
const clamp = (x: number): number => Math.max(0, Math.min(1, x));
const days = (iso: string | null): number | null => (iso ? (Date.now() - Date.parse(iso)) / 864e5 : null);

interface Doc { name: string; tags: string; summary: string; body: string }
const docs = new WeakMap<ModRecord, Doc>();
export function doc(m: ModRecord): Doc {
  let d = docs.get(m);
  if (!d) docs.set(m, (d = { name: stemmed(splitName(m.name) + " " + m.name), tags: stemmed(m.tags.join(" ")), summary: stemmed(m.summary), body: stemmed((m.body ?? "").slice(0, 12_000)) }));
  return d;
}
/** Rare words say more about a mod than words half the catalogue uses. */
export function poolIdf(pool: readonly ModRecord[], parsed: Parsed): Map<string, number> {
  const out = new Map<string, number>();
  const n = Math.max(pool.length, 1);
  for (const t of new Set(parsed.groups.flatMap((g) => g.terms.map((x) => x.t)))) {
    let df = 0;
    for (const m of pool) { const d = doc(m); if ((d.name + d.summary).includes(` ${t} `)) df++; }
    out.set(t, n < 20 ? 1 : 0.55 + 0.45 * clamp(Math.log((n + 1) / (df + 1)) / Math.log(n + 1) / 0.6));
  }
  return out;
}
export function relevance(m: ModRecord, p: Parsed, idf: Map<string, number>): { score: number; matched: string[] } {
  if (!p.groups.length) return { score: 0, matched: [] };
  const d = doc(m);
  const matched: string[] = [];
  let miss = 1, sum = 0, tot = 0;
  for (const g of p.groups) {
    let best = 0, extra = 0, loose = 0, firm = false;
    for (const t of g.terms) {
      const key = ` ${t.t} `;
      const f = d.name.includes(key) ? 1 : d.summary.includes(key) ? 0.85 : d.tags.includes(key) ? 0.7 : d.body.includes(key) ? 0.45 : 0;
      if (!f) continue;
      if (t.part) loose++; else firm = true;
      const v = f * t.w * (idf.get(t.t) ?? 1);
      if (v > best) { extra += best * 0.15; best = v; } else extra += v * 0.15;
    }
    // One loose word out of a phrase ("ai" from "squad ai") is a hint, not a match.
    const weak = !firm && loose === 1;
    const s = clamp(best + Math.min(extra, 0.2)) * (weak ? 0.4 : 1);
    if (s > 0.25 && !weak) matched.push(g.name);
    miss *= 1 - s * 0.72 * g.weight;
    sum += s * g.weight;
    tot += g.weight;
  }
  // Mostly "how strongly does it match something you asked for", partly "how much of the request does it cover".
  return { score: clamp(0.75 * (1 - miss) + 0.25 * (sum / tot) * 1.6), matched };
}

export function scoreMod(m: ModRecord, c: RankContext): Score {
  const reasons: string[] = [], warnings: string[] = [];
  const rel = relevance(m, c.parsed, c.idf);
  let r = rel.score;
  if (rel.matched.length) reasons.push(`matches ${rel.matched.slice(0, 5).join(", ")}`);
  const focus = c.focus ?? searchFocus(c.parsed.text);
  let subjectFit = 1, subjectTitle = false;
  for (const f of focus) {
    const hit = matchFocus(m, f);
    subjectFit = Math.min(subjectFit, hit);
    if (f.sourceOnly?.test(m.summary)) { subjectFit *= 0.64; warnings.push("may be a framework rather than standalone gameplay"); }
    if (hit === 1 && f.facet.every((t) => t.test(m.name))) { r = Math.max(r,0.99); subjectTitle = true; }
    if (hit === 1) {
      r = Math.max(r, 0.76);
      reasons.unshift(`listing describes ${f.label}`);
      if (f.strong && !f.strong.test([m.name, m.summary, m.body ?? "", ...m.tags].join(" "))) { subjectFit = Math.min(subjectFit, 0.82); warnings.push("described as dark; pitch-black lighting is unconfirmed"); }
    } else if (hit > 0) warnings.push(`only partial evidence for ${f.label}`);
  }
  const d = doc(m);
  // Map authors often say how well their map runs. Asked only about performance, that does not make it a performance mod.
  const perfOnly = c.parsed.groups.length > 0 && c.parsed.groups.every((g) => g.name === "performance");
  if (perfOnly && (m.kind === "map" || d.tags.includes(" map ")) && !/performance|fps|optimi[sz]|\blag|stutter/i.test(m.name)) {
    r *= 0.6;
    warnings.push("a map that mentions performance, not a performance mod");
  }
  // "Faster" or "render" in passing is not about performance: the listing itself has to say so.
  if (perfOnly && !/performance|fps|optimi[sz]|\blag|stutter|frame ?rate/i.test([m.name, m.summary, ...m.tags].join(" "))) r *= 0.4;
  const bad = c.parsed.avoid.find((a) => d.name.includes(` ${a.t} `) || d.summary.includes(` ${a.t} `) || d.tags.includes(` ${a.t} `));
  if (bad) { r *= 0.25; warnings.push(`mentions "${bad.t}", which you asked to avoid (${bad.why})`); }

  // Compatibility: only what the author declared, or a provider confirmed, for the version and loader asked about.
  const want: Want = { gameVersion: c.gameVersion, loader: c.loader };
  const verified = c.verified?.get(m.uid);
  const fit = compatibility(m, want, verified);
  let comp: number | null = null;
  if (c.gameVersion && m.gameVersions.length) {
    const ok = declares(m.gameVersions, c.gameVersion);
    if (ok) { comp = 1; reasons.push(`declares support for ${c.gameVersion}`); }
    else { comp = fit.version === false ? 0 : null; warnings.push(`does not list ${c.gameVersion}; declares ${m.gameVersions.slice(-3).join(", ")}`); }
  }
  if (c.loader && m.loaders.length) {
    if (fit.build === false) { comp = 0; warnings.push(`no ${c.loader} build listed`); }
    else if (fit.build === true) comp ??= 0.8;
    else if (c.loader === "quilt" && m.loaders.includes("fabric")) warnings.push("Fabric listed; Quilt compatibility unconfirmed");
    else warnings.push(`${c.loader} build not listed, but not ruled out`);
  }
  if (c.gameVersion && c.loader && fit.state === "compatible") {
    comp = 1;
    if (verified) reasons.push("a release confirms both the requested game version and loader");
    else if (Array.isArray(m.extra.compatibilityPairs)) reasons.push("a listed file declares both the requested game version and loader");
  } else if (c.gameVersion && c.loader && fit.state === "incompatible") {
    if (verified === false) warnings.unshift("no release supports both the requested game version and loader");
    comp = 0;
  } else if (c.gameVersion && c.loader && comp !== 0 && (fit.version !== null || fit.build !== null)) {
    if (comp !== null) comp = Math.min(comp, 0.65);
    warnings.push("no single release confirmed for both the requested game version and loader");
  } else if ((c.gameVersion || c.loader) && fit.state === "unknown" && comp === null) warnings.push(`compatibility with ${targetName(want)} unknown`);
  let fusionWeight = 1;
  if (c.game?.key === "bonelab" && asksFusionSupport(c.parsed.text) && !isFusion(m)) {
    const evidence = fusionEvidence(m);
    if (evidence.state === "declared") reasons.unshift(evidence.reason);
    else { warnings.unshift(evidence.reason); fusionWeight = evidence.state === "contradicted" ? 0.18 : evidence.state === "inferred" ? 0.87 : 0.8; }
  }

  // Implementation: observable craft signals only. Without at least two there is nothing to judge.
  const ev: [boolean, number, string][] = [
    [!!m.sourceUrl, 0.3, "public source"], [(m.extra.versionCount as number) >= 4, 0.2, `${m.extra.versionCount} releases`],
    [(m.body?.length ?? 0) > 800, 0.2, "substantial documentation"], [/\bconfig(ur|s|\b)/i.test(`${m.summary} ${m.body ?? ""}`), 0.15, "configurable"], [!!m.license && !/unknown|all-rights/i.test(m.license), 0.1, `${m.license} licence`],
  ];
  const good = ev.filter((e) => e[0]);
  const impl = m.body !== null || m.extra.versionCount !== undefined ? clamp(0.3 + good.reduce((n, e) => n + e[1], 0) * 0.75) : good.length >= 2 ? 0.6 : null;
  if (good.length) reasons.push(good.map((e) => e[2]).join(", "));

  // Community: approval rate, not size. A small mod everybody liked beats a huge one nobody endorsed.
  let comm: number | null = null;
  if (m.rating !== null) comm = clamp(m.rating);
  else if (m.likes !== null && m.downloads !== null && m.downloads >= 30) {
    const prior = RATE[m.provider] ?? 0.01;
    const rate = (m.likes + 3) / (m.downloads + 3 / prior);
    comm = clamp(0.5 + Math.log10(rate / prior) * 0.35);
  } else if (m.likes !== null && m.downloads === null && m.likes > 0) comm = clamp(0.45 + Math.log10(m.likes + 1) * 0.12);
  if (comm !== null && comm > 0.65) reasons.push(m.rating !== null ? `rated ${Math.round(m.rating * 100)}%` : `${m.likes} likes on ${m.downloads ?? "unknown"} downloads, above average for ${m.provider}`);

  let maint: number | null = null;
  const age = days(m.updatedAt);
  if (m.deprecated) { maint = 0; warnings.push("marked deprecated or discontinued"); }
  else if (age !== null && Number.isFinite(age) && age >= 0) {
    maint = age < 60 ? 1 : age < 180 ? 0.85 : age < 365 ? 0.65 : age < 730 ? 0.4 : 0.2;
    reasons.push(`updated ${m.updatedAt!.slice(0, 10)}`);
    if (age > 730) warnings.push(`no update in ${Math.floor(age / 365)} years`);
  }

  // Originality here means "not what everyone already installs"; reuploads are handled by de-duplication.
  let orig: number | null = null;
  if (m.downloads !== null) orig = clamp(1.05 - Math.log10(m.downloads + 10) / 7);
  if (attributionSignal(m) === "unofficial") { warnings.push("self-described unofficial release or reupload; original authorship unverified"); }
  if (m.extra.reuploadOf) { orig = 0; warnings.push(`looks like a reupload of ${String(m.extra.reuploadOf)}`); }

  const perf: number | null = null; // No provider publishes benchmarks, so this stays unknown instead of guessed.

  const factors: Score["factors"] = { relevance: r, compatibility: comp, implementation: impl, community: comm, maintenance: maint, originality: orig, performance: perf };
  const w = { ...WEIGHTS, ...c.weights };
  // Novelty preference moves weight from popularity-correlated community signals to originality.
  w.originality *= 0.5 + c.novelty * 1.5;
  let num = 0, den = 0, known = 0;
  for (const k of Object.keys(w) as Factor[]) {
    const v = factors[k];
    den += w[k];
    if (v !== null) known += w[k];
    num += w[k] * (v ?? 0.45);
  }
  let total = (num / den) * 100;
  if (c.adoption && m.downloads !== null) {
    const used = clamp((Math.log10(m.downloads + 1) - 2) / 5);
    total = total * (1 - c.adoption) + used * 100 * c.adoption;
    if (used > 0.7) reasons.push(`proven in wide use (${m.downloads.toLocaleString("en-US")} downloads)`);
  }
  // Quality cannot rescue something off-topic, broken for the target version, or dead.
  total *= 0.35 + 0.65 * Math.min(1, r / 0.55);
  total *= fusionWeight * (0.24 + 0.76 * subjectFit);
  if (subjectTitle) total += Math.min(4, (100 - total) * 0.25);
  if (comp === 0) total *= 0.4;
  else if (comp === null && c.gameVersion && c.loader) total *= 0.93; // less evidence than separately declared fields
  if (m.deprecated) total *= 0.5;
  const share = known / den;
  return { total: Math.round(total * 10) / 10, factors, ...(c.gameVersion || c.loader ? { compatibility: fit.state } : {}), confidence: share > 0.85 ? "high" : share > 0.6 ? "medium" : "low", reasons, warnings, matched: rel.matched };
}
/** Median likes per download. Measured on 2026-12-28 for Thunderstore, Modrinth, Nexus, Steam and GTA5-Mods; the rest are estimates. */
const RATE: Partial<Record<string, number>> = { thunderstore: 0.00007, modrinth: 0.0017, nexus: 0.025, steam: 0.029, gamebanana: 0.01, gta5mods: 0.005, modworkshop: 0.02, modio: 0.01, curseforge: 0.0001 };
