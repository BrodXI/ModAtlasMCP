import type { Dependency, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { satisfies } from "../util/version.ts";
import { mapPool } from "../util/pool.ts";

/**
 * Chooses one version per mod so every declared constraint holds.
 * Depth-first search with conflict-directed backjumping: when a mod has no workable version, the search returns
 * straight to the most recent choice that caused it. If no solution exists, the least important requested mod
 * involved in the conflict is dropped, reported, and the rest is solved again.
 */
export interface Root { uid: string; /** Exact version to keep, if the user pinned one. */ pin?: string; /** Never drop. */ fixed?: boolean }
export interface SolveOptions {
  /** Every version usable for the target game version and loader, best first. */
  candidates(uid: string): Promise<VersionRecord[]>;
  maxSteps?: number;
  /** Includes transitive candidates. Prevent a catalog with runaway fan-out from consuming unbounded resources. */
  maxProjects?: number;
  signal?: AbortSignal;
}
export interface Solution {
  chosen: Map<string, VersionRecord>;
  requiredBy: Map<string, Set<string>>;
  dropped: { uid: string; reason: string }[];
  external: { by: string; name: string; note?: string }[];
  steps: number;
  diagnostics: { uid: string; kind: "cycle" | "unknown" | "unresolved"; detail: string }[];
}
interface Constraint { by: string; range: string | null; versionId?: string | null | undefined }
const matches = (v: VersionRecord, d: Pick<Dependency, "range"> & { versionId?: string | null | undefined }): boolean | null =>
  d.versionId && v.id !== d.versionId ? false : satisfies(v.version, d.range);
const clashes = (v: VersionRecord, d: Dependency): boolean =>
  d.kind === "incompatible" ? matches(v,d) !== false : (d.kind === "required" || d.kind === "optional") && matches(v,d) === false;
const ok = (v: VersionRecord, cs: readonly Constraint[]): boolean => cs.every((c) => matches(v,c) !== false);

export async function solve(rootsIn: readonly Root[], o: SolveOptions): Promise<Solution> {
  let roots = [...new Map(rootsIn.map((r) => [r.uid, r])).values()];
  const dropped: Solution["dropped"] = [];
  const cache = new Map<string, VersionRecord[]>();
  const requested = new Set<string>();
  let steps = 0;
  const errors = new Map<string, string>();
  const load = async (uid: string): Promise<VersionRecord[]> => {
    let c = cache.get(uid);
    if (!c) {
      o.signal?.throwIfAborted();
      requested.add(uid);
      if (requested.size > (o.maxProjects ?? 512)) throw new Error("dependency project limit exceeded; narrow the selection");
      c = await o.candidates(uid).catch((e: unknown) => {
        if (e instanceof ProviderError && e.kind === "cancelled") throw e;
        errors.set(uid, (e as Error).message);
        return [];
      });
      cache.set(uid, c);
    }
    return c;
  };
  // Walk the likely dependency closure in parallel first; the search itself then runs almost entirely from memory.
  const warm = async (uids: string[]): Promise<void> => {
    let front = uids.filter((u) => !cache.has(u));
    while (front.length) {
      o.signal?.throwIfAborted();
      const got = await mapPool(front, 10, load, o.signal);
      front = [...new Set(got.flatMap((v) => (v[0]?.dependencies ?? []).filter((d) => d.kind === "required" && d.uid).map((d) => d.uid!)))].filter((u) => !cache.has(u));
    }
  };

  for (;;) {
    await warm(roots.map((r) => r.uid));
    const chosen = new Map<string, VersionRecord>();
    const cons = new Map<string, Constraint[]>(roots.map((r) => [r.uid, [{ by: "", range: null }]]));
    const pins = new Map(roots.flatMap((r) => (r.pin ? [[r.uid, r.pin]] : [])));
    const viable = async (uid: string): Promise<VersionRecord[]> => {
      const pin = pins.get(uid);
      return (await load(uid)).filter((v) => (!pin || v.version === pin || v.id === pin) && ok(v, cons.get(uid) ?? []));
    };
    /** null = solved; otherwise the set of mods whose choices made this impossible. */
    const search = async (): Promise<Set<string> | null> => {
      if (++steps > (o.maxSteps ?? 20_000)) throw new Error("solver step limit reached");
      if (steps % 200 === 0) { o.signal?.throwIfAborted(); await new Promise((r) => setImmediate(r)); }
      let next: string | null = null, options: VersionRecord[] = [], best = Infinity;
      for (const uid of cons.keys()) {
        if (chosen.has(uid)) continue;
        const v = await viable(uid);
        if (v.length < best) { best = v.length; next = uid; options = v; if (best <= 1) break; }
      }
      if (next === null) return null;
      const uid = next;
      const conflict = new Set<string>([uid, ...(cons.get(uid) ?? []).map((c) => c.by).filter(Boolean)]);
      for (const v of options) {
        let clash = false;
        for (const d of v.dependencies) {
          const other = d.uid === uid ? v : d.uid ? chosen.get(d.uid) : undefined;
          if (!other) continue;
          if (clashes(other,d)) { conflict.add(d.uid!); clash = true; }
        }
        for (const [u, c] of chosen) if (c.dependencies.some((d) => d.uid === uid && clashes(v,d))) { conflict.add(u); clash = true; }
        if (clash) continue;
        const touched: string[] = [];
        chosen.set(uid, v);
        for (const d of v.dependencies) if (d.kind === "required" && d.uid && d.uid !== uid) { cons.set(d.uid, [...(cons.get(d.uid) ?? []), { by: uid, range: d.range, versionId: d.versionId }]); touched.push(d.uid); }
        const res = await search();
        if (!res) return null;
        chosen.delete(uid);
        for (const t of touched.reverse()) { const l = cons.get(t)!.slice(0, -1); if (l.length) cons.set(t, l); else cons.delete(t); }
        if (!res.has(uid)) return res; // this choice was not involved, so other versions of it cannot help
        for (const r of res) conflict.add(r);
      }
      return conflict;
    };
    const conflict = await search();
    if (!conflict) {
      const requiredBy = new Map<string, Set<string>>();
      const external: Solution["external"] = [];
      const diagnostics: Solution["diagnostics"] = [];
      for (const [u, v] of chosen) {
        if (v.unread) diagnostics.push({ uid:u, kind:"unknown", detail:"provider did not return full dependency information" });
        for (const d of v.dependencies) {
          if (d.kind === "required") {
            if (d.uid) requiredBy.set(d.uid, (requiredBy.get(d.uid) ?? new Set()).add(u));
            else external.push({ by:u, name:d.name, ...(d.note ? {note:d.note} : {}) });
          }
          const target = d.uid ? chosen.get(d.uid) : null;
          if (!d.uid && (d.kind === "required" || d.kind === "incompatible")) diagnostics.push({ uid:u,kind:"unresolved",detail:"unresolved " + d.kind + " dependency: " + d.name });
          if (target && d.kind !== "embedded" && matches(target,d) === null) diagnostics.push({ uid:u,kind:"unknown",detail:"uninterpreted constraint on " + d.uid + ": " + d.range });
        }
      }
      // DFS over the selected releases, not hypothetical candidates. A cycle can be loadable;
      // report it without promising a dependency-first order inside it.
      const done = new Set<string>(), active = new Map<string, number>(), stack: string[] = [];
      const walk = (u: string): void => {
        if (done.has(u)) return;
        active.set(u,stack.length); stack.push(u);
        for (const d of chosen.get(u)!.dependencies) {
          const t = d.uid;
          if (!t || d.kind !== "required" || !chosen.has(t)) continue;
          if (active.has(t)) diagnostics.push({ uid:u,kind:"cycle",detail:[...stack.slice(active.get(t)!),t].join(" -> ") });
          else walk(t);
        }
        stack.pop(); active.delete(u); done.add(u);
      };
      for (const u of chosen.keys()) walk(u);
      return { chosen, requiredBy, dropped, external, steps, diagnostics };
    }
    // Blame the lowest-priority root that leads to the conflict.
    const leads = (root: string): boolean => {
      const seen = new Set<string>(), q = [root];
      while (q.length) {
        const u = q.pop()!;
        if (conflict.has(u)) return true;
        if (seen.has(u)) continue;
        seen.add(u);
        for (const d of cache.get(u)?.[0]?.dependencies ?? []) if (d.kind === "required" && d.uid) q.push(d.uid);
      }
      return false;
    };
    const direct = roots.filter((r) => !r.fixed && conflict.has(r.uid));
    const victim = (direct.length ? direct : roots.filter((r) => !r.fixed && leads(r.uid))).at(-1) ?? roots.filter((r) => !r.fixed).at(-1);
    if (!victim) throw new Error(`the required mods cannot be satisfied together: ${[...conflict].join(", ")}`);
    const empty = [...conflict].filter((u) => !cache.get(u)?.length);
    dropped.push({ uid: victim.uid, reason: empty.includes(victim.uid) ? (errors.get(victim.uid) ?? "no version for the requested game version and loader") : empty.length ? `needs ${empty.join(", ")}, which has no usable version` : `version conflict with ${[...conflict].filter((u) => u !== victim.uid).join(", ")}` });
    roots = roots.filter((r) => r !== victim);
  }
}
/** Dependencies first; ties keep the given order so the result is stable. */
export function loadOrder(uids: readonly string[], deps: (uid: string) => readonly string[]): string[] {
  const out: string[] = [], state = new Map<string, 1 | 2>(), all = new Set(uids);
  const visit = (u: string): void => {
    if (state.has(u) || !all.has(u)) return;
    state.set(u, 1);
    for (const d of [...deps(u)].sort()) visit(d);
    state.set(u, 2);
    out.push(u);
  };
  for (const u of uids) visit(u);
  return out;
}
