import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isSea } from "node:sea";

/** The packaged Windows build ships the same program twice: a windowless app and the command line one. */
export const APP_EXE = "Mod Atlas.exe";
export const CLI_EXE = "mod-atlas.exe";

export const packaged = (): boolean => isSea();
export const isApp = (exe = process.execPath): boolean => basename(exe).toLowerCase() === APP_EXE.toLowerCase();

/** What AI apps must run to start the server. The packaged build never registers the windowless app. */
export function serverCommand(script: string, exe = process.execPath, sea = packaged()): { command: string; args: string[] } {
  if (!sea) return { command: exe, args: [script] };
  return { command: isApp(exe) ? join(dirname(exe), CLI_EXE) : exe, args: [] };
}

/** Folder that holds skill/: beside the packaged program, or one above dist/ and src/. */
export const appRoot = (script: string, exe = process.execPath, sea = packaged()): string => (sea ? dirname(exe) : dirname(dirname(script)));

const edge = (): string | undefined =>
  [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .flatMap((d) => (d ? [join(d, "Microsoft", "Edge", "Application", "msedge.exe")] : []))
    .find((p) => existsSync(p));

/** Opens the setup page: in its own window when asked and Edge is there, otherwise in the default browser. */
export function openPage(url: string, ownWindow: boolean): void {
  const browser = ownWindow && process.platform === "win32" ? edge() : undefined;
  if (browser) { spawn(browser, [`--app=${url}`, "--window-size=900,820"], { detached: true, stdio: "ignore" }).on("error", () => openPage(url, false)).unref(); return; }
  const [cmd, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  execFile(cmd, args, () => undefined);
}
