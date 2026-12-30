import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { subDir } from "./util/paths.ts";

/** Credentials Mod Atlas understands. Environment variables win over stored values. */
export const CREDENTIALS = {
  curseforge: { env: "CURSEFORGE_API_KEY", label: "CurseForge API key", url: "https://console.curseforge.com/#/api-keys" },
  modio: { env: "MODIO_API_KEY", label: "mod.io API key or OAuth token", url: "https://mod.io/me/access" },
  steam: { env: "STEAM_API_KEY", label: "Steam Web API key", url: "https://steamcommunity.com/dev/apikey" },
  nexus: { env: "NEXUS_API_KEY", label: "Nexus Mods API key", url: "https://www.nexusmods.com/users/myaccount?tab=api+access" },
  github: { env: "GITHUB_TOKEN", label: "GitHub token (raises rate limits)", url: "https://github.com/settings/personal-access-tokens/new" },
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
let modioStamp = "";
function stamp(): string {
  // Detect replacement/removal by a separate CLI without invoking a keychain for each search.
  for (const ext of ["dpapi", "ref"]) {
    const file = path("modio", ext), st = statSync(file, { throwIfNoEntry: false, bigint: true });
    if (st) return file + st.ino + ":" + st.mtimeNs;
  }
  return path("modio", "absent");
}
function writePrivate(file: string, value: string): void {
  const tmp = file + "." + randomUUID();
  try {
    writeFileSync(tmp, value, { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}
function environment(id: CredentialId): string | undefined {
  return (id === "modio" ? process.env.MODIO_ACCESS_TOKEN?.trim() : undefined) || process.env[CREDENTIALS[id].env]?.trim();
}

export function getCredential(id: CredentialId): string | null {
  const env = environment(id);
  if (env) return env.trim();
  if (id === "modio") { const mark = stamp(); if (mark !== modioStamp) { cache.delete(id); modioStamp = mark; } }
  if (cache.has(id)) return cache.get(id)!;
  const v = read(id);
  cache.set(id, v);
  return v;
}
function read(id: string): string | null {
  try {
    if (existsSync(path(id, "dpapi"))) return Buffer.from(run("powershell.exe", [...PS, UNPROTECT], readFileSync(path(id, "dpapi"), "utf8")).trim(), "base64").toString("utf8");
    if (id !== "modio" && existsSync(path(id, "plain"))) return readFileSync(path(id, "plain"), "utf8").trim() || null;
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
  // Do not discard a working mod.io secret before a replacement is securely stored.
  if (id !== "modio") removeCredential(id);
  cache.delete(id);
  if (process.platform === "win32") {
    writePrivate(path(id, "dpapi"), run("powershell.exe", [...PS, PROTECT], Buffer.from(v, "utf8").toString("base64")).trim());
    rmSync(path(id, "plain"), { force: true });
    return "Windows DPAPI (current user)";
  }
  try {
    if (process.platform === "darwin") run("security", ["-i"], `add-generic-password -U -s mod-atlas -a ${id} -w "${v.replace(/["\\]/g, "\\$&")}"\n`);
    else run("secret-tool", ["store", "--label=Mod Atlas", "service", "mod-atlas", "account", id], v);
    writePrivate(path(id, "ref"), randomUUID());
    if (read(id) === v) {
      rmSync(path(id, "plain"), { force: true });
      return process.platform === "darwin" ? "macOS Keychain" : "Secret Service";
    }
    if (id === "modio") throw new Error("OS credential store did not confirm save");
    rmSync(path(id, "ref"), { force: true });
  } catch {
    if (id === "modio") throw new Error("mod.io requires an available OS credential store; use an environment variable for an ephemeral session");
    // Other providers preserve their legacy fallback.
  }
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
    } catch {
      if (id === "modio") throw new Error("OS credential store could not confirm mod.io credential removal");
    }
  }
  for (const e of ["dpapi", "plain", "ref"]) rmSync(path(id, e), { force: true });
  cache.delete(id);
}
export function credentialSource(id: CredentialId): "environment" | "stored" | "missing" {
  if (environment(id)) return "environment";
  return getCredential(id) ? "stored" : "missing";
}
