import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./util/paths.ts";

export interface Config {
  /** Providers the user switched off. */
  disabledProviders: string[];
  /** Mods never to recommend: uids or plain words matched against name, author and tags. */
  exclude: string[];
  allowNsfw: boolean;
  /** 0 = ignore popularity entirely, 1 = strongly prefer little-known mods. */
  novelty: number;
  /** Overrides for the ranking weights. */
  weights: Record<string, number>;
  /** Optional Ollama-compatible embedding endpoint for semantic re-ranking. */
  embeddings: { url: string; model: string } | null;
  /** Extra directories to scan for installed mods. */
  scanDirs: string[];
  /** AI apps the user disconnected, by name. Installing and updating leave them alone. Unset until first recorded. */
  disconnectedClients?: string[];
}
const DEFAULTS: Config = { disabledProviders: [], exclude: [], allowNsfw: false, novelty: 0.35, weights: {}, embeddings: null, scanDirs: [] };
const file = (): string => join(dataDir(), "config.json");

const read = (): Partial<Config> => JSON.parse(readFileSync(file(), "utf8").replace(/^\ufeff/, "")) as Partial<Config>;

export function loadConfig(): Config {
  try {
    return { ...DEFAULTS, ...(existsSync(file()) ? read() : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}
export function saveConfig(patch: Partial<Config>): Config {
  const next = { ...loadConfig(), ...patch };
  // A file that cannot be read loads as defaults; keep it rather than write those over it.
  if (existsSync(file())) try { read(); } catch { copyFileSync(file(), `${file()}.unreadable`); }
  const tmp = `${file()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, file());
  return next;
}
