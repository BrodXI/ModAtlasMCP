import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { configure } from "./clients.ts";
import { credentialSource, CREDENTIALS, isCredentialId, removeCredential, setCredential, type CredentialId } from "./credentials.ts";
import { store } from "./db.ts";
import { resolveGame } from "./games.ts";
import { serveHttp } from "./http.ts";
import { PROVIDERS } from "./providers/index.ts";
import { createServer, VERSION } from "./server.ts";
import { serveUi } from "./ui.ts";
import { appRoot, isApp, openPage, packaged, serverCommand } from "./util/app.ts";
import { dataDir } from "./util/paths.ts";

const HELP = `Mod Atlas ${VERSION}

  mod-atlas                     run as an MCP server over stdio (what AI clients start)
  mod-atlas http [--port 3920]  run over HTTP; needs MODATLAS_HTTP_TOKEN or prints a new token
  mod-atlas ui                  open setup and settings (AI apps, mod sites, keys, preferences)
  mod-atlas setup [name]        store a provider key from the terminal
  mod-atlas key remove <name>   delete a stored key
  mod-atlas configure           add Mod Atlas and its skill to the AI clients on this computer
                                (apps you disconnected stay that way; --all reconnects them)
  mod-atlas unconfigure         remove them again
  mod-atlas sync <game>         download a game's catalogue now
  mod-atlas doctor              check this installation and every provider
`;
const self = fileURLToPath(import.meta.url);
// Double-clicking "Mod Atlas.exe" opens the setup window; everything else defaults to the MCP server.
const app = packaged() && isApp();
const [cmd = app ? "ui" : "serve", ...args] = process.argv.slice(2);
const flag = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

const skillDir = (): string | null => { const d = join(appRoot(self), "skill", "mod-atlas"); return existsSync(d) ? d : null; };

/** Reads a secret without echoing it. */
async function askSecret(q: string): Promise<string> {
  process.stdout.write(q);
  if (!process.stdin.isTTY) { const rl = createInterface({ input: process.stdin }); for await (const l of rl) { rl.close(); return l.trim(); } return ""; }
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((r) => {
    let s = "";
    const on = (d: Buffer): void => { for (const c of d.toString()) { if (c === "\r" || c === "\n") { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off("data", on); process.stdout.write("\n"); return r(s.trim()); } if (c === "\u0003") process.exit(130); if (c === "\u007f" || c === "\b") s = s.slice(0, -1); else if (c >= " ") s += c; } };
    process.stdin.on("data", on);
  });
}
async function main(): Promise<void> {
  switch (cmd) {
    case "serve": case "stdio": {
      const s = createServer();
      await s.connect(new StdioServerTransport());
      const bye = (): void => { try { store().close(); } catch { /* already closed */ } process.exit(0); };
      process.stdin.on("close", bye);
      process.on("SIGINT", bye);
      process.on("SIGTERM", bye);
      setTimeout(() => { try { store().cacheTrim(); } catch { /* next start will do */ } }, 30_000).unref();
      return;
    }
    case "http": {
      const token = process.env.MODATLAS_HTTP_TOKEN || randomBytes(24).toString("base64url");
      if (token.length < 16) throw new Error("MODATLAS_HTTP_TOKEN must have at least 16 characters");
      const port = Number(flag("port") ?? 3920), host = flag("host") ?? "127.0.0.1";
      await serveHttp({ port, host, token, allowedHosts: (process.env.MODATLAS_ALLOWED_HOSTS ?? "").split(",").map((x) => x.trim()).filter(Boolean) });
      console.log(`Listening on http://${host}:${port}/mcp${process.env.MODATLAS_HTTP_TOKEN ? "" : `\nBearer token for this run: ${token}`}`);
      return;
    }
    case "ui": {
      const own = app || args.includes("--app");
      // A closed window sends no goodbye, so the app stops once the page has been silent for a while.
      const { url, server } = await serveUi(0, { command: serverCommand(self), skill: skillDir() }, own ? 180_000 : 0);
      server.on("close", () => process.exit(0));
      console.log(`Setup page: ${url}\nPress Finish on the page, or Ctrl+C here, when you are done.`);
      if (!args.includes("--no-open")) openPage(own ? `${url}&app=1` : url, own);
      return;
    }
    case "setup": {
      const ids = args[0] ? [args[0]] : (Object.keys(CREDENTIALS) as string[]);
      for (const id of ids) {
        if (!isCredentialId(id)) throw new Error(`unknown key "${id}"; choose from ${Object.keys(CREDENTIALS).join(", ")}`);
        const v = await askSecret(`${CREDENTIALS[id].label}\n  ${CREDENTIALS[id].url}\n  currently ${credentialSource(id)}; paste it, or press Enter to skip: `);
        if (v) console.log(`  saved in ${setCredential(id, v)}`);
      }
      return;
    }
    case "key":
      if (args[0] !== "remove" || !isCredentialId(args[1] ?? "")) throw new Error("usage: mod-atlas key remove <name>");
      removeCredential(args[1] as CredentialId);
      console.log("removed");
      return;
    case "configure": case "unconfigure": {
      // Register whatever is running now: the packaged program, or the Node the script installer brought.
      const l = configure(cmd === "configure" ? serverCommand(self) : null, skillDir(), undefined, args.includes("--all"));
      console.log(l.join("\n") || "No supported AI client found. See docs/INSTALL.md for manual setup.");
      return;
    }
    case "sync": {
      const g = await resolveGame(args.join(" "));
      if (!g) throw new Error("no provider lists that game");
      for (const p of Object.values(PROVIDERS)) if (p.sync && g.ids[p.id]) { const r = await p.sync(g, { force: true, onProgress: (d, t, n) => process.stderr.write(`\r${p.label} ${d}/${t} ${n}   `) }); console.log(`\n${p.label}: ${r.total} mods, ${r.added} changed`); }
      return;
    }
    case "doctor": {
      console.log(`Mod Atlas ${VERSION} · Node ${process.version} · ${process.platform}\nData: ${dataDir()} · ${store().count()} mods indexed`);
      const probe: Record<string, [string, string]> = { thunderstore: ["lethal company", "mimics"], modrinth: ["minecraft", "sodium"], curseforge: ["minecraft", "jei"], nexus: ["valheim", "farming"], steam: ["project zomboid", "winter"], modio: ["bonelab", "gun"], gamebanana: ["skyrim", "armor"], moddb: ["fallout 4", "x"], github: ["valheim", "farming"], gitlab: ["minecraft", "fabric"], modworkshop: ["payday 2", "weapon"], gta5mods: ["gta v", "x"] };
      await Promise.all(Object.values(PROVIDERS).map(async (p) => {
        const t = Date.now(), [g, q] = probe[p.id]!;
        try { await p.search({ text: q, limit: 5 }, (await resolveGame(g))!, { signal: AbortSignal.timeout(12_000) }); console.log(`  ok      ${p.label} (${Date.now() - t} ms)`); }
        catch (e) { console.log(`  ${(e as { kind?: string }).kind === "auth" ? "no key " : "FAILED "} ${p.label}: ${(e as Error).message}`); }
      }));
      process.exit(0);
      return;
    }
    case "version": case "--version": case "-v": console.log(VERSION); return;
    default: console.log(HELP); if (!["help", "--help", "-h"].includes(cmd)) process.exitCode = 1;
  }
}
main().catch((e: Error) => { console.error(`mod-atlas: ${e.message}`); process.exit(1); });
