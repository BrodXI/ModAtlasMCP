import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { parse as parseYaml, stringify } from "yaml";
import type { GameDef } from "../games.ts";
import { subDir } from "../util/paths.ts";
import { mapPool } from "../util/pool.ts";
import { rawFetch } from "../util/http.ts";
import { compareVersions } from "../util/version.ts";
import { assertPackPersistenceAllowed, lockfile, type Pack, type PackEntry } from "./model.ts";

export type Format = GameDef["exports"][number];
export interface ExportResult { format: Format; files: string[]; checks: { ok: boolean; check: string }[]; skipped: { name: string; reason: string }[]; instructions: string[] }
const EPOCH = new Date("2020-01-01T00:00:00Z"); // fixed timestamps keep exports byte-for-byte reproducible
const slug = (s: string): string => s.replace(/[^\w.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || "modpack";
/** Jar names come from uploaders; keep only the last path segment and safe characters. */
const safeFile = (s: string): string => s.split(/[\\/]/).pop()!.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/^\.+/, "");

/** The only download hosts the .mrpack specification allows. */
export const MRPACK_HOSTS = new Set(["cdn.modrinth.com", "github.com", "raw.githubusercontent.com", "gitlab.com"]);

function mrpack(p: Pack): { data: Uint8Array; skipped: ExportResult["skipped"] } {
  const skipped: ExportResult["skipped"] = [];
  if (!p.gameVersion) throw new Error("an .mrpack needs a Minecraft version; rebuild the pack with game_version");
  const files = p.entries.flatMap((e) => {
    const f = e.version.file;
    if (!f?.url || !f.hashes.sha1 || !f.hashes.sha512 || !f.size) { skipped.push({ name: e.name, reason: `${e.provider} publishes no direct link with sha512; add it by hand from ${e.url}` }); return []; }
    if (!MRPACK_HOSTS.has(new URL(f.url).hostname)) { skipped.push({ name: e.name, reason: `launchers refuse links to ${new URL(f.url).hostname} in an .mrpack; add it by hand from ${e.url}` }); return []; }
    const side = (s: string | null): string => (s === "required" || s === "optional" || s === "unsupported" ? s : "required");
    // An entry unsupported on both sides would never install; treat contradictory metadata as "required".
    const env = { client: side(e.clientSide), server: side(e.serverSide) };
    if (env.client === "unsupported" && env.server === "unsupported") env.client = env.server = "required";
    return [{ path: `${e.folder ?? "mods"}/${safeFile(f.filename)}`, hashes: { sha1: f.hashes.sha1, sha512: f.hashes.sha512 }, env, downloads: [f.url], fileSize: f.size }];
  }).sort((a, b) => a.path.localeCompare(b.path));
  const key = { fabric: "fabric-loader", quilt: "quilt-loader", forge: "forge", neoforge: "neoforge" }[p.loader ?? ""];
  if (key && !p.loaderVersion) throw new Error(`the ${p.loader} version could not be looked up; pass loader_version`);
  const index = { formatVersion: 1, game: "minecraft", versionId: "1.0.0", name: p.name, summary: p.experience.slice(0, 250), files, dependencies: { minecraft: p.gameVersion, ...(key ? { [key]: p.loaderVersion } : {}) } };
  return { data: zipSync({ "modrinth.index.json": [strToU8(JSON.stringify(index, null, 2)), { mtime: EPOCH }] }), skipped };
}
function curseforge(p: Pack): { data: Uint8Array; skipped: ExportResult["skipped"] } {
  const skipped: ExportResult["skipped"] = [];
  const mine = p.entries.filter((e) => e.provider === "curseforge" || (skipped.push({ name: e.name, reason: "not from CurseForge" }), false));
  if (!mine.length) throw new Error("a CurseForge export needs mods found on CurseForge; build the pack with providers: [\"curseforge\"]");
  const manifest = { minecraft: { version: p.gameVersion, modLoaders: [{ id: `${p.loader}-${p.loaderVersion}`, primary: true }] }, manifestType: "minecraftModpack", manifestVersion: 1, name: p.name, version: "1.0.0", author: "", files: mine.map((e) => ({ projectID: Number(e.uid.split(":")[1]), fileID: Number(e.version.id), required: true })), overrides: "overrides" };
  const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return { data: zipSync({ "manifest.json": [strToU8(JSON.stringify(manifest, null, 2)), { mtime: EPOCH }], "modlist.html": [strToU8(`<ul>\n${mine.map((e) => `<li><a href="${esc(e.url)}">${esc(e.name)}</a></li>`).join("\n")}\n</ul>`), { mtime: EPOCH }] }), skipped };
}
/** r2modman / Thunderstore Mod Manager profile: a ZIP holding export.r2x (YAML). Format read from r2modmanPlus (MIT). */
function r2modman(p: Pack): { data: Uint8Array; skipped: ExportResult["skipped"] } {
  const skipped: ExportResult["skipped"] = [];
  const mods = p.entries.flatMap((e) => {
    const v = /^(\d+)\.(\d+)\.(\d+)$/.exec(e.version.version);
    if (e.provider !== "thunderstore" || !v) { skipped.push({ name: e.name, reason: `${e.provider} mods cannot be part of a Thunderstore profile; install from ${e.url}` }); return []; }
    return [{ name: e.uid.slice(e.uid.indexOf("/") + 1), version: { major: +v[1]!, minor: +v[2]!, patch: +v[3]! }, enabled: true }];
  });
  if (!mods.length) throw new Error("no Thunderstore mods in this pack");
  // Gale reads this, and so does importing the profile back.
  const community = p.entries.find((e) => e.provider === "thunderstore")!.uid.slice("thunderstore:".length).split("/")[0];
  return { data: zipSync({ "export.r2x": [strToU8(stringify({ profileName: p.name, ...(community ? { community } : {}), mods })), { mtime: EPOCH }] }), skipped };
}
const orderedMaps = (p: Pack): string[] => [...new Set(p.entries.flatMap((e) => e.maps ?? []))];
function zomboid(p: Pack): { ini: string; skipped: ExportResult["skipped"]; notes: string[] } {
  const skipped: ExportResult["skipped"] = [], notes: string[] = [];
  const items = p.entries.filter((e) => e.provider === "steam" || (skipped.push({ name: e.name, reason: "not a Workshop item; install by hand" }), false));
  const b42 = !/^b?(uild)?\s*41/i.test(p.gameVersion ?? "42");
  const ids: string[] = [];
  for (const e of items) {
    if (!e.modIds?.length) { skipped.push({ name: e.name, reason: "its page does not state a mod id, so Mods= needs it added by hand after the first download" }); continue; }
    if (e.modIds.length > 1) notes.push(`${e.name} contains several mods (${e.modIds.join(", ")}); all are listed, remove the variants you do not want`);
    ids.push(...e.modIds);
  }
  const ini = [`# ${p.name}`, "# Merge these lines into Zomboid/Server/<your server>.ini. Order is load order.", `Mods=${[...new Set(ids)].map((i) => (b42 ? "\\" : "") + i).join(";")}`, `WorkshopItems=${items.map((e) => e.uid.slice(6)).join(";")}`, `Map=${[...orderedMaps(p), "Muldraugh, KY"].join(";")}`, ""].join("\n");
  return { ini, skipped, notes };
}
function guide(p: Pack, game: GameDef): string {
  const cats = new Map<string, PackEntry[]>();
  for (const e of p.entries) { const k = e.role === "pick" ? (e.category ?? "other") : e.role === "base" ? "loader" : "dependencies"; cats.set(k, [...(cats.get(k) ?? []), e]); }
  const esc = (s: string): string => s.replace(/[|\[\]<>\n]/g, " ");
  return `# ${p.name}\n\n${p.experience}\n\n- Game: ${game.name}${p.gameVersion ? ` ${p.gameVersion}` : ""}\n- Loader: ${p.loader ?? "none"}${p.loaderVersion ? ` ${p.loaderVersion}` : ""}\n- Mods: ${p.entries.length}\n- Compatibility: ${p.verdict.level} (${p.verdict.summary})\n\n${game.notes.map((n) => `> ${n}`).join("\n")}\n\n` +
    [...cats].map(([c, l]) => `## ${c}\n\n${l.map((e) => `- [${esc(e.name)}](${e.url}) ${esc(e.version.version)}${e.reasons[0] ? `: ${esc(e.reasons[0])}` : ""}`).join("\n")}`).join("\n\n") +
    `\n\n## Load order\n\n${p.entries.map((e, i) => `${i + 1}. ${esc(e.name)}`).join("\n")}\n` +
    (p.findings.length ? `\n## Known issues\n\n${p.findings.filter((f) => f.level !== "overlap").slice(0, 60).map((f) => `- **${f.level}**: ${esc(f.detail)}`).join("\n")}\n` : "") + (p.external.length ? `\n## Install separately\n\n${p.external.map((x) => `- ${esc(x.name)} (needed by ${esc(p.entries.find((e) => e.uid === x.by)?.name ?? x.by)})`).join("\n")}\n` : "");
}

/** Reads an exported file back and checks it against the pack it came from. */
export function validateExport(format: Format, data: Uint8Array, p: Pack): ExportResult["checks"] {
  const c: ExportResult["checks"] = [];
  const t = (check: string, ok: boolean): void => { c.push({ ok, check }); };
  try {
    const z = unzipSync(data);
    const text = (n: string): string => new TextDecoder().decode(z[n]!);
    if (format === "mrpack") {
      t("modrinth.index.json present", !!z["modrinth.index.json"]);
      const j = JSON.parse(text("modrinth.index.json")) as { formatVersion: number; dependencies: Record<string, string>; files: { path: string; hashes: { sha1: string; sha512: string }; downloads: string[]; fileSize: number; env: object }[] };
      t("format version 1 with Minecraft and loader versions", j.formatVersion === 1 && !!j.dependencies.minecraft && Object.keys(j.dependencies).length === (p.loader ? 2 : 1));
      t("every path is unique and stays inside mods/, resourcepacks/ or shaderpacks/", new Set(j.files.map((f) => f.path.toLowerCase())).size === j.files.length && j.files.every((f) => /^(?:mods|resourcepacks|shaderpacks)\/[^/\\]+\.(jar|zip)$/i.test(f.path) && !f.path.includes("..")));
      t("every file has sha1, sha512, size and an https link", j.files.every((f) => /^[0-9a-f]{40}$/.test(f.hashes.sha1) && /^[0-9a-f]{128}$/.test(f.hashes.sha512) && f.fileSize > 0 && f.downloads.every((d) => d.startsWith("https://"))));
      t("all links use hosts the .mrpack specification allows", j.files.every((f) => f.downloads.every((d) => MRPACK_HOSTS.has(new URL(d).hostname))));
    } else if (format === "r2modman") {
      const y = parseYaml(text("export.r2x")) as { profileName: string; mods: { name: string; version: { major: number; minor: number; patch: number }; enabled: boolean }[] };
      t("export.r2x parses", !!y.profileName && Array.isArray(y.mods));
      t("every entry is Team-Package with a numeric version", y.mods.every((m) => /^[^\s/]+-[^-\s/]+$/.test(m.name) && [m.version.major, m.version.minor, m.version.patch].every(Number.isInteger)));
      const have = new Map(y.mods.map((m) => [m.name, `${m.version.major}.${m.version.minor}.${m.version.patch}`]));
      t("no duplicate packages", have.size === y.mods.length);
      const bad = p.entries.filter((e) => e.provider === "thunderstore").flatMap((e) => e.dependsOn).filter((d) => d.startsWith("thunderstore:") && !have.has(d.slice(d.indexOf("/") + 1)));
      t("every dependency is in the profile", bad.length === 0);
      t("versions match the lockfile", p.entries.filter((e) => e.provider === "thunderstore").every((e) => compareVersions(have.get(e.uid.slice(e.uid.indexOf("/") + 1)) ?? "0", e.version.version) === 0));
    } else if (format === "curseforge") {
      const j = JSON.parse(text("manifest.json")) as { files: { projectID: number; fileID: number }[] };
      t("every file has numeric project and file ids", j.files.every((f) => f.projectID > 0 && f.fileID > 0));
    }
  } catch (e) { t(`archive can be read back (${(e as Error).message})`, false); }
  return c;
}
export async function exportPack(p: Pack, game: GameDef, o: { format?: Format; dir?: string; checkLinks?: boolean; signal?: AbortSignal }): Promise<ExportResult> {
  assertPackPersistenceAllowed(p);
  const format = o.format ?? game.exports[0]!;
  if (!game.exports.includes(format)) throw new Error(`${game.name} supports: ${game.exports.join(", ")}`);
  const dir = o.dir ? resolve(o.dir) : join(subDir("exports"), `${slug(p.name)}-${p.id.slice(5)}`);
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  const write = (n: string, d: string | Uint8Array): void => { const f = join(dir, n), tmp = `${f}.tmp`; writeFileSync(tmp, d); renameSync(tmp, f); files.push(f); };
  const checks: ExportResult["checks"] = [];
  let skipped: ExportResult["skipped"] = [];
  const instructions: string[] = [];
  const base = slug(p.name);
  if (format === "mrpack" || format === "r2modman" || format === "curseforge") {
    const r = format === "mrpack" ? mrpack(p) : format === "r2modman" ? r2modman(p) : curseforge(p);
    const n = `${base}.${format === "mrpack" ? "mrpack" : format === "r2modman" ? "r2z" : "zip"}`;
    write(n, r.data);
    skipped = r.skipped;
    checks.push(...validateExport(format, readFileSync(join(dir, n)), p));
    instructions.push(format === "mrpack" ? "Prism Launcher: Add Instance > Import > choose the .mrpack. The Modrinth App opens it directly." : format === "r2modman" ? "r2modman or Thunderstore Mod Manager: select the game, then Settings > Profile > Import local mod or profile > From file > choose the .r2z." : "CurseForge app: Create Custom Profile > Import > choose the .zip.");
    if (o.checkLinks) {
      const links = p.entries.flatMap((e) => (e.version.file?.url && !e.url.includes("nexusmods") ? [{ url: e.version.file.url, size: e.version.file.size }] : []));
      const bad: string[] = [];
      await mapPool(links, 8, async (l) => {
        try {
          const r = await rawFetch(l.url, { headers: { range: "bytes=0-0" }, timeout: 20_000, ...(o.signal ? { signal: o.signal } : {}) });
          const size = Number(/\/(\d+)$/.exec(r.headers.get("content-range") ?? "")?.[1] ?? NaN);
          await r.body?.cancel();
          if (l.size && Number.isFinite(size) && size !== l.size) bad.push(`${l.url} (size differs)`);
        } catch (e) { bad.push(`${l.url} (${(e as Error).message})`); }
      }, o.signal);
      checks.push({ ok: !bad.length, check: `${links.length - bad.length} of ${links.length} download links answer with the expected size${bad.length ? `; failing: ${bad.slice(0, 5).join(", ")}` : ""}` });
    }
  } else if (format === "zomboid-server") {
    const z = zomboid(p);
    write("server-settings.ini", z.ini);
    skipped = z.skipped;
    write("workshop-items.txt", p.entries.filter((e) => e.provider === "steam").map((e) => `${e.url}  ${e.name}`).join("\n") + "\n");
    const n = /^WorkshopItems=(.*)$/m.exec(z.ini)![1]!.split(";").filter(Boolean);
    checks.push({ ok: n.length > 0 && n.every((x) => /^\d+$/.test(x)), check: "every Workshop id is numeric" }, { ok: new Set(n).size === n.length, check: "no duplicate Workshop ids" });
    instructions.push("Merge server-settings.ini into your server's .ini, or subscribe to the items in workshop-items.txt for single player.", ...z.notes);
  } else instructions.push("Follow INSTALL.md; there is no import format for this game that Mod Atlas can write.");
  const lock = lockfile(p);
  write("mod-atlas.lock.json", lock.json);
  write("INSTALL.md", guide(p, game));
  checks.push({ ok: lockfile(JSON.parse(JSON.stringify(p)) as Pack).sha256 === lock.sha256, check: "lockfile is reproducible" });
  return { format, files, checks, skipped, instructions };
}
