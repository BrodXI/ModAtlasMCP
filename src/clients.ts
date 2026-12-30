import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Registers Mod Atlas with AI clients. Every edited file is backed up first, and only the mod-atlas entry is touched. */
interface Client { name: string; file: string; key: "mcpServers" | "servers"; present: boolean }
export function clients(): Client[] {
  const h = homedir(), win = process.platform === "win32", mac = process.platform === "darwin";
  const roaming = process.env.APPDATA ?? join(h, "AppData", "Roaming");
  const base = win ? roaming : mac ? join(h, "Library", "Application Support") : (process.env.XDG_CONFIG_HOME ?? join(h, ".config"));
  const c = (name: string, file: string, key: Client["key"] = "mcpServers", probe = dirname(file)): Client => ({ name, file, key, present: existsSync(probe) });
  const out = [c("Claude Desktop", join(base, "Claude", "claude_desktop_config.json")), c("Cursor", join(h, ".cursor", "mcp.json")), c("VS Code", join(base, "Code", "User", "mcp.json"), "servers"), c("Windsurf", join(h, ".codeium", "windsurf", "mcp_config.json"))];
  if (win) {
    // The Microsoft Store build of Claude keeps its config in a redirected folder.
    const pk = join(process.env.LOCALAPPDATA ?? join(h, "AppData", "Local"), "Packages");
    try { for (const d of readdirSync(pk)) if (/^Claude_/.test(d)) out.push(c("Claude Desktop (Store)", join(pk, d, "LocalCache", "Roaming", "Claude", "claude_desktop_config.json"))); } catch { /* no packages folder */ }
  }
  return out;
}
export interface Command { command: string; args: string[] }
export function editConfig(file: string, key: Client["key"], cmd: Command | null): "added" | "updated" | "removed" | "unchanged" {
  const raw = existsSync(file) ? readFileSync(file, "utf8").replace(/^\ufeff/, "") : "";
  let j: Record<string, Record<string, unknown> | undefined>;
  try { j = raw.trim() ? (JSON.parse(raw) as typeof j) : {}; } catch { throw new Error(`${file} is not plain JSON (it may contain comments); add the server by hand`); }
  const had = JSON.stringify(j[key]?.["mod-atlas"] ?? null);
  if (cmd) (j[key] ??= {})["mod-atlas"] = { ...(key === "servers" ? { type: "stdio" } : {}), ...cmd };
  else if (j[key]) delete j[key]!["mod-atlas"];
  if (JSON.stringify(j[key]?.["mod-atlas"] ?? null) === had) return "unchanged";
  mkdirSync(dirname(file), { recursive: true });
  if (raw && !existsSync(`${file}.before-mod-atlas`)) copyFileSync(file, `${file}.before-mod-atlas`);
  writeFileSync(`${file}.tmp`, JSON.stringify(j, null, 2) + "\n");
  renameSync(`${file}.tmp`, file);
  return cmd ? (had === "null" ? "added" : "updated") : "removed";
}
const claudeCli = (args: string[]): boolean => {
  try { execFileSync("claude", args, { stdio: "ignore", timeout: 30_000, shell: process.platform === "win32", windowsHide: true }); return true; } catch { return false; }
};
export interface ClientStatus { name: string; connected: boolean }
/** True when the file already has a mod-atlas entry. Reads only; an unreadable file counts as not connected. */
function hasEntry(file: string, key: Client["key"]): boolean {
  try {
    const j = JSON.parse(readFileSync(file, "utf8").replace(/^\ufeff/, "")) as Record<string, Record<string, unknown> | undefined>;
    return !!j[key]?.["mod-atlas"];
  } catch { return false; }
}
const CODE = "Claude Code";
/** The AI apps found on this computer, one row per name, and whether Mod Atlas is set up in each. */
export function clientStatus(): ClientStatus[] {
  const out = new Map<string, boolean>();
  for (const c of clients()) if (c.present) { const name = c.name.replace(" (Store)", ""); out.set(name, (out.get(name) ?? false) || hasEntry(c.file, c.key)); }
  // Claude Code keeps user-wide servers here; reading it is far quicker than asking its command line.
  if (claudeCli(["--version"])) out.set(CODE, hasEntry(join(homedir(), ".claude.json"), "mcpServers"));
  return [...out].map(([name, connected]) => ({ name, connected }));
}
/** Adds (or, with a null command, removes) Mod Atlas. "only" limits this to one app by its clientStatus name. */
export function configure(cmd: Command | null, skillSource: string | null, only?: string): string[] {
  const log: string[] = [];
  for (const c of clients()) {
    if (!c.present || (only && c.name.replace(" (Store)", "") !== only)) continue;
    try { log.push(`${c.name}: ${editConfig(c.file, c.key, cmd)}`); } catch (e) { log.push(`${c.name}: skipped, ${(e as Error).message}`); }
  }
  if ((!only || only === CODE) && claudeCli(["--version"])) {
    claudeCli(["mcp", "remove", "--scope", "user", "mod-atlas"]);
    // Passed through a shell on Windows, so paths with spaces need quoting there.
    const q = (s: string): string => (process.platform === "win32" && /\s/.test(s) ? `"${s}"` : s);
    if (cmd) log.push(`Claude Code: ${claudeCli(["mcp", "add", "--scope", "user", "mod-atlas", "--", q(cmd.command), ...cmd.args.map(q)]) ? "added" : "could not be configured; see docs/INSTALL.md"}`);
    else log.push("Claude Code: removed");
  }
  const skill = join(homedir(), ".claude", "skills", "mod-atlas");
  // Removing one app keeps the skill, which the others may still be using.
  if (!cmd) { if (!only && existsSync(join(skill, "SKILL.md"))) { rmSync(skill, { recursive: true, force: true }); log.push("Skill: removed"); } }
  else if (skillSource && existsSync(skillSource)) { mkdirSync(skill, { recursive: true }); cpSync(skillSource, skill, { recursive: true }); log.push(`Skill: installed to ${skill}`); }
  return log;
}
