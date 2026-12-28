import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { subDir } from "./util/paths.ts";

/** Credentials Mod Atlas understands. Environment variables win over stored values. */
export const CREDENTIALS = {
  curseforge: { env: "CURSEFORGE_API_KEY", label: "CurseForge API key", url: "https://console.curseforge.com/#/api-keys" },
  modio: { env: "MODIO_API_KEY", label: "mod.io API key or OAuth token", url: "https://mod.io/me/access" },
  steam: { env: "STEAM_API_KEY", label: "Steam Web API key", url: "https://steamcommunity.com/dev/apikey" },
  nexus: { env: "NEXUS_API_KEY", label: "Nexus Mods API key", url: "https://www.nexusmods.com/users/myaccount?tab=api+access" },
  github: { env: "GITHUB_TOKEN", label: "GitHub token (raises rate limits)", url: "https://github.com/settings/tokens" },
  gitlab: { env: "GITLAB_TOKEN", label: "GitLab token", url: "https://gitlab.com/-/user_settings/personal_access_tokens" },
} as const;
export type CredentialId = keyof typeof CREDENTIALS;
export const isCredentialId = (s: string): s is CredentialId => Object.hasOwn(CREDENTIALS, s);

/**
 * Storage backend per platform:
 *  - Windows: DPAPI (CurrentUser scope), one encrypted file per key.
 *  - macOS: login Keychain.   - Linux: Secret Service when `secret-tool` works.
 *  - Fallback: a 0600 file, reported as "file (not encrypted)" so nobody is misled.
 * Secrets go to helper processes over stdin, never on the command line, except on macOS where
 * `security` only reads interactively; there the value is piped to its `-i` mode.
 */
const path = (id: string, ext: string): string => join(subDir("credentials"), `${id}.${ext}`);
const run = (cmd: string, args: string[], input?: string): string =>
  execFileSync(cmd, args, { input: input ?? "", encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: 15_000, windowsHide: true });
const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];
const PROTECT = "Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))";
const UNPROTECT = PROTECT.replace("::Protect(", "::Unprotect(");

const cache = new Map<string, string | null>();

export function getCredential(id: CredentialId): string | null {
  const env = process.env[CREDENTIALS[id].env];
  if (env) return env.trim();
  if (cache.has(id)) return cache.get(id)!;
  const v = read(id);
  cache.set(id, v);
  return v;
}
function read(id: string): string | null {
  try {
    if (existsSync(path(id, "dpapi"))) return Buffer.from(run("powershell.exe", [...PS, UNPROTECT], readFileSync(path(id, "dpapi"), "utf8")).trim(), "base64").toString("utf8");
    if (existsSync(path(id, "plain"))) return readFileSync(path(id, "plain"), "utf8").trim() || null;
    // The marker file avoids asking the OS keychain about keys that were never stored.
    if (!existsSync(path(id, "ref"))) return null;
    if (process.platform === "darwin") return run("security", ["find-generic-password", "-s", "mod-atlas", "-a", id, "-w"]).trim() || null;
    return run("secret-tool", ["lookup", "service", "mod-atlas", "account", id]).trim() || null;
  } catch {
    return null;
  }
}
/** Stores a credential and returns a description of where it went. */
export function setCredential(id: CredentialId, value: string): string {
  const v = value.trim();
  if (!v || /[\r\n\0]/.test(v)) throw new Error("empty or malformed credential");
  removeCredential(id);
  cache.delete(id);
  if (process.platform === "win32") {
    writeFileSync(path(id, "dpapi"), run("powershell.exe", [...PS, PROTECT], Buffer.from(v, "utf8").toString("base64")).trim());
    return "Windows DPAPI (current user)";
  }
  try {
    if (process.platform === "darwin") run("security", ["-i"], `add-generic-password -U -s mod-atlas -a ${id} -w "${v.replace(/["\\]/g, "\\$&")}"\n`);
    else run("secret-tool", ["store", "--label=Mod Atlas", "service", "mod-atlas", "account", id], v);
    writeFileSync(path(id, "ref"), "");
    if (read(id) === v) return process.platform === "darwin" ? "macOS Keychain" : "Secret Service";
    rmSync(path(id, "ref"), { force: true });
  } catch { /* no usable keychain; fall through */ }
  rmSync(path(id, "ref"), { force: true });
  writeFileSync(path(id, "plain"), v, { mode: 0o600 });
  chmodSync(path(id, "plain"), 0o600);
  return "file (not encrypted, readable only by you)";
}
export function removeCredential(id: CredentialId): void {
  if (existsSync(path(id, "ref"))) {
    try {
      if (process.platform === "darwin") run("security", ["delete-generic-password", "-s", "mod-atlas", "-a", id]);
      else run("secret-tool", ["clear", "service", "mod-atlas", "account", id]);
    } catch { /* already gone */ }
  }
  for (const e of ["dpapi", "plain", "ref"]) rmSync(path(id, e), { force: true });
  cache.delete(id);
}
export function credentialSource(id: CredentialId): "environment" | "stored" | "missing" {
  if (process.env[CREDENTIALS[id].env]) return "environment";
  return getCredential(id) ? "stored" : "missing";
}
