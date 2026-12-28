// stdout belongs to the MCP stdio transport, so every log line goes to stderr.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
const min = LEVELS[(process.env.MODATLAS_LOG as keyof typeof LEVELS) ?? "warn"] ?? 30;
export function log(level: keyof typeof LEVELS, msg: string, extra?: unknown): void {
  if (LEVELS[level] < min) return;
  process.stderr.write(`[mod-atlas] ${level} ${msg}${extra === undefined ? "" : " " + JSON.stringify(extra)}\n`);
}
