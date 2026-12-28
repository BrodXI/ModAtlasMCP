import { createHash } from "node:crypto";
import { satisfies } from "../util/version.ts";
import { plain } from "../util/text.ts";
import { mapPool } from "../util/pool.ts";
import { store } from "../db.ts";
import { readMixin } from "./classfile.ts";
import { readAssembly } from "./dotnet.ts";
import { openZipBuffer, openZipUrl, type Zip } from "./zip.ts";

export type Relation = "required" | "optional" | "breaks" | "conflicts";
export interface IdDep { id: string; /** Any one of these ranges satisfies it. */ ranges: string[]; relation: Relation }
/** What an archive itself declares and touches, read without executing anything. */
export interface Artifact {
  kind: "fabric" | "quilt" | "forge" | "neoforge" | "bepinex" | "melonloader" | "other";
  /** Every loader this archive carries metadata for. */
  loaders: string[];
  ids: { id: string; version: string | null; name?: string }[];
  /** Ids also satisfied by this archive: "provides" entries and bundled jars. */
  provides: { id: string; version: string | null }[];
  deps: IdDep[];
  side: "client" | "server" | "both" | null;
  /** Patched game code: "target#method", with how it is patched. */
  patches: { target: string; method: string; how: string }[];
  assemblies: { name: string; version: string; sha: string }[];
  /** Game files this archive replaces. */
  overrides: string[];
  networked: boolean | null;
  notes: string[];
}
const blank = (): Artifact => ({ kind: "other", loaders: [], ids: [], provides: [], deps: [], side: null, patches: [], assemblies: [], overrides: [], networked: null, notes: [] });

/** Mod metadata files are often almost-JSON: raw newlines in strings, comments, trailing commas. */
export function looseJson(s: string): unknown {
  const t = s.replace(/^\ufeff/, "");
  try { return JSON.parse(t); } catch { /* repair below */ }
  let out = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (q) {
      if (c === "\\") { out += c + (t[++i] ?? ""); continue; }
      if (c === '"') q = false;
      out += c === "\n" ? "\\n" : c === "\r" ? "" : c === "\t" ? "\\t" : c;
    } else if (c === '"') { q = true; out += c; }
    else if (c === "/" && t[i + 1] === "/") { while (i < t.length && t[i] !== "\n") i++; }
    else if (c === "/" && t[i + 1] === "*") { i = t.indexOf("*/", i) + 1; if (i <= 0) break; }
    else if (c === "," && /^\s*[}\]]/.test(t.slice(i + 1, i + 200))) continue;
    else out += c;
  }
  return JSON.parse(out);
}
/** Enough TOML for mods.toml: tables, arrays of tables, scalars and multi-line strings. */
export function miniToml(s: string): { mods: Record<string, string>[]; deps: Record<string, string>[]; root: Record<string, string> } {
  const out = { mods: [] as Record<string, string>[], deps: [] as Record<string, string>[], root: {} as Record<string, string> };
  let cur = out.root;
  const src = s.replace(/'''[\s\S]*?'''|"""[\s\S]*?"""/g, (m) => JSON.stringify(m.slice(3, -3)));
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const h = /^\[\[?\s*([^\]]+?)\s*\]\]?/.exec(line);
    if (h) {
      cur = {};
      if (h[1] === "mods") out.mods.push(cur);
      else if (h[1]!.startsWith("dependencies")) out.deps.push(cur);
      continue;
    }
    const kv = /^([\w.\-"]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^#]*))/.exec(line);
    if (kv) cur[kv[1]!.replace(/"/g, "")] = (kv[2] ?? kv[3] ?? kv[4] ?? "").trim();
  }
  return out;
}
const ranges = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(ranges) : v && typeof v === "object" ? ranges((v as { versions?: unknown; any?: unknown }).versions ?? (v as { any?: unknown }).any ?? "*") : ["*"]);

export interface InspectOptions { patches?: boolean; depth?: number }
export async function inspectZip(z: Zip, o: InspectOptions = {}): Promise<Artifact> {
  const a = blank();
  const has = (n: string): boolean => z.entries.some((e) => e.name === n);
  const text = async (n: string): Promise<string> => (await z.read(n, 4e6)).toString("utf8");
  const mixinConfigs: string[] = [];
  const nested: string[] = [];
  const manifest = has("META-INF/MANIFEST.MF") ? await text("META-INF/MANIFEST.MF").catch(() => "") : "";
  const jarVersion = /^Implementation-Version:\s*(\S+)/m.exec(manifest)?.[1] ?? null;

  if (has("fabric.mod.json")) {
    a.kind = "fabric"; a.loaders.push("fabric");
    try {
      const j = looseJson(await text("fabric.mod.json")) as Record<string, unknown>;
      a.ids.push({ id: String(j.id), version: String(j.version ?? "") || null, ...(j.name ? { name: plain(String(j.name), 80) } : {}) });
      a.side = j.environment === "client" ? "client" : j.environment === "server" ? "server" : "both";
      for (const p of (j.provides as string[] | undefined) ?? []) a.provides.push({ id: p, version: String(j.version ?? "") || null });
      for (const [k, rel] of [["depends", "required"], ["recommends", "optional"], ["suggests", "optional"], ["breaks", "breaks"], ["conflicts", "conflicts"]] as const)
        for (const [id, v] of Object.entries((j[k] as Record<string, unknown> | undefined) ?? {})) a.deps.push({ id, ranges: ranges(v), relation: rel });
      for (const m of (j.mixins as (string | { config: string })[] | undefined) ?? []) mixinConfigs.push(typeof m === "string" ? m : m.config);
      for (const n of (j.jars as { file: string }[] | undefined) ?? []) nested.push(n.file);
    } catch (e) { a.notes.push(`fabric.mod.json could not be parsed: ${(e as Error).message.slice(0, 80)}`); }
  } else if (has("quilt.mod.json")) {
    a.kind = "quilt";
    try {
      const j = (looseJson(await text("quilt.mod.json")) as { quilt_loader: { id: string; version: string; depends?: (string | { id: string; versions?: unknown; optional?: boolean })[]; breaks?: (string | { id: string; versions?: unknown })[]; provides?: (string | { id: string })[] } }).quilt_loader;
      a.ids.push({ id: j.id, version: j.version });
      for (const d of j.depends ?? []) a.deps.push(typeof d === "string" ? { id: d, ranges: ["*"], relation: "required" } : { id: d.id, ranges: ranges(d.versions ?? "*"), relation: d.optional ? "optional" : "required" });
      for (const d of j.breaks ?? []) a.deps.push(typeof d === "string" ? { id: d, ranges: ["*"], relation: "breaks" } : { id: d.id, ranges: ranges(d.versions ?? "*"), relation: "breaks" });
      for (const p of j.provides ?? []) a.provides.push({ id: typeof p === "string" ? p : p.id, version: j.version });
    } catch { a.notes.push("quilt.mod.json could not be parsed"); }
  }
  if (has("quilt.mod.json")) a.loaders.push("quilt");
  for (const [file, kind] of [["META-INF/neoforge.mods.toml", "neoforge"], ["META-INF/mods.toml", "forge"]] as const) {
    if (!has(file)) continue;
    a.loaders.push(kind);
    if (a.kind !== "other") continue; // multi-loader jar: Fabric metadata was already read
    a.kind = kind;
    const t = miniToml(await text(file));
    for (const m of t.mods) a.ids.push({ id: m.modId ?? "", version: /\$\{/.test(m.version ?? "") ? jarVersion : (m.version ?? null), ...(m.displayName ? { name: plain(m.displayName, 80) } : {}) });
    for (const d of t.deps) if (d.modId) {
      const type = d.type?.toLowerCase() ?? (d.mandatory === "false" ? "optional" : "required");
      a.deps.push({ id: d.modId, ranges: [d.versionRange || "*"], relation: type === "incompatible" ? "breaks" : type === "discouraged" ? "conflicts" : type === "optional" ? "optional" : "required" });
    }
    a.side = "both";
    for (const m of /^MixinConfigs:\s*(.+)$/m.exec(manifest)?.[1]?.split(",") ?? []) mixinConfigs.push(m.trim());
  }

  if ((o.depth ?? 0) < 2) {
    const inner = nested.length ? nested : z.entries.filter((e) => /^META-INF\/(jars|jarjar)\/[^/]+\.jar$/.test(e.name)).map((e) => e.name);
    for (const n of inner.slice(0, 80)) {
      try {
        const sub = await inspectZip(await openZipBuffer(await z.read(n, 12e6)), { patches: false, depth: (o.depth ?? 0) + 1 });
        a.provides.push(...sub.ids.map(({ id, version }) => ({ id, version })), ...sub.provides);
      } catch { a.notes.push(`bundled ${n.split("/").pop()} not readable`); }
    }
  }
  if (o.patches && a.kind !== "other") {
    for (const c of mixinConfigs) {
      if (!has(c)) continue;
      try {
        const j = looseJson(await text(c)) as { package?: string; mixins?: string[]; client?: string[]; server?: string[] };
        const names = [...(j.mixins ?? []), ...(j.client ?? []), ...(j.server ?? [])].map((n) => `${(j.package ?? "").replace(/\./g, "/")}/${n.replace(/\./g, "/")}.class`);
        const found = await mapPool(names.slice(0, 250), 6, async (n) => (has(n) ? readMixin(await z.read(n, 2e6)) : null));
        for (const m of found) if (m) for (const t of m.targets) for (const i of m.injections) for (const meth of i.methods) a.patches.push({ target: t, method: meth, how: i.kind });
      } catch { a.notes.push(`mixin config ${c} not readable`); }
    }
    a.overrides = z.entries.map((e) => e.name).filter((n) => /^(assets|data)\/minecraft\//.test(n) && !/\/(lang|tags|atlases)\//.test(n)).slice(0, 400);
  }

  const dlls = z.entries.filter((e) => /\.dll$/i.test(e.name) && e.size < 30e6);
  if (a.kind === "other" && dlls.length) {
    a.networked = false;
    for (const e of dlls.slice(0, 25)) {
      const buf = await z.read(e, 30e6).catch(() => null);
      const info = buf && readAssembly(buf);
      if (!info) continue;
      a.assemblies.push({ name: info.name, version: info.version, sha: createHash("sha256").update(buf).digest("hex").slice(0, 16) });
      a.networked ||= info.usesNetcode && info.plugins.length > 0;
      if (info.plugins.length) a.kind = "bepinex";
      if (info.melon) { a.kind = "melonloader"; a.ids.push({ id: info.melon.name, version: info.melon.version, name: info.melon.name }); }
      for (const p of info.plugins) a.ids.push({ id: p.guid, version: p.version, name: p.name });
      for (const d of info.dependencies) a.deps.push({ id: d.guid, ranges: [d.version ? (/^[\d.]+$/.test(d.version) ? `>=${d.version}` : d.version) : "*"], relation: d.soft ? "optional" : "required" });
      for (const i of info.incompatibilities) a.deps.push({ id: i, ranges: ["*"], relation: "breaks" });
      for (const h of info.harmony) if (h.method) a.patches.push({ target: h.type, method: h.method, how: "Harmony" });
    }
    if (a.kind !== "other") a.loaders.push(a.kind);
  }
  if (a.kind === "other" || a.kind === "bepinex" || a.kind === "melonloader")
    a.overrides.push(...z.entries.map((e) => e.name).filter((n) => /(^|\/)config\/.+\.(cfg|json|ya?ml|toml)$/i.test(n)).slice(0, 100));
  return a;
}
/** Inspects a remote archive, caching the result: published files never change. */
export async function inspectUrl(url: string, o: InspectOptions = {}, signal?: AbortSignal): Promise<Artifact & { bytes: number }> {
  const key = `artifact3:${o.patches ? "p" : ""}:${url}`;
  const hit = store().cacheGet(key);
  if (hit) return { ...(JSON.parse(hit.body) as Artifact), bytes: 0 };
  const z = await openZipUrl(url, signal);
  try {
    const a = await inspectZip(z, o);
    store().cachePut(key, null, JSON.stringify(a), 365 * 864e5);
    return { ...a, bytes: z.bytesRead() };
  } finally { await z.close(); }
}
/** true / false / null (cannot tell) for "does this version meet any of these ranges". */
export function meets(version: string | null, rs: string[]): boolean | null {
  if (rs.some((r) => r.trim() === "*" || r.trim() === "")) return true;
  if (!version) return null;
  let unknown = false;
  for (const r of rs) { const s = satisfies(version, r); if (s) return true; if (s === null) unknown = true; }
  return unknown ? null : false;
}
