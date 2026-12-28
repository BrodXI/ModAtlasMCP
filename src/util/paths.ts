import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

/** Where Mod Atlas keeps its database, config and exports. Override with MODATLAS_HOME. */
export function dataDir(): string {
  const dir =
    process.env.MODATLAS_HOME ??
    (process.platform === "win32"
      ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ModAtlas", "data")
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support", "ModAtlas")
        : join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "mod-atlas"));
  mkdirSync(dir, { recursive: true });
  return dir;
}
export function subDir(name: string): string {
  const d = join(dataDir(), name);
  mkdirSync(d, { recursive: true });
  return d;
}
