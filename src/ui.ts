import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { clientStatus, configure, type Command } from "./clients.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { credentialSource, CREDENTIALS, isCredentialId, removeCredential, setCredential } from "./credentials.ts";
import { checkKey, type KeyCheck } from "./key-check.ts";
import { PROVIDERS, usable } from "./providers/index.ts";
import { VERSION } from "./server.ts";
import { openPage } from "./util/app.ts";
import { PAGE } from "./ui-page.ts";

/** What connecting an AI app needs: how to start this server, and where its skill is. */
export interface Setup { command: Command; skill: string | null }
interface Request { toggle?: string; on?: boolean; credential?: string; value?: string | null; check?: string; client?: string; connect?: boolean; finish?: boolean; openKey?: string; prefs?: { novelty: number; allowNsfw: boolean; exclude: string[] } }

/** How the page reaches the outside world; tests replace both. */
export interface Outside { open: (url: string) => void; check: typeof checkKey }
const OUTSIDE: Outside = { open: (url) => openPage(url, false), check: checkKey };
type Checks = Map<string, KeyCheck["state"]>;

function state(checks: Checks, setup?: Setup): object {
  const c = loadConfig();
  return {
    version: VERSION,
    config: { novelty: c.novelty, allowNsfw: c.allowNsfw, exclude: c.exclude },
    clients: setup ? clientStatus() : null,
    providers: Object.values(PROVIDERS).map((p) => { const cr = p.credential; return { id: p.id, label: p.label, coverage: p.coverage, disabled: c.disabledProviders.includes(p.id), ready: usable(p), credential: cr, source: cr ? credentialSource(cr) : null, credLabel: cr ? CREDENTIALS[cr].label : null, credUrl: cr ? CREDENTIALS[cr].url : null, check: cr ? (checks.get(cr) ?? null) : null }; }),
  };
}

/** Applies one change from the page and returns the line to show for it. */
async function apply(b: Request, checks: Checks, outside: Outside, setup?: Setup): Promise<string> {
  // The app window is not a browser people are signed in to, so key pages open in their own browser.
  if (b.openKey && isCredentialId(b.openKey)) { outside.open(CREDENTIALS[b.openKey].url); return "Opened in your browser."; }
  if (b.toggle && Object.hasOwn(PROVIDERS, b.toggle)) { const off = new Set(loadConfig().disabledProviders); if (b.on) off.delete(b.toggle); else off.add(b.toggle); saveConfig({ disabledProviders: [...off] }); return "Saved."; }
  if (b.credential && isCredentialId(b.credential)) {
    checks.delete(b.credential);
    if (b.value === null) { removeCredential(b.credential); return "Key removed."; }
    const where = setCredential(b.credential, b.value ?? "");
    const r = await outside.check(b.credential);
    checks.set(b.credential, r.state);
    const env = credentialSource(b.credential) === "environment" ? " An environment variable overrides the saved key, and that is the one checked." : "";
    if (r.state !== "works") throw new Error(r.message + env);
    return `${r.message} Saved in ${where}. Restart your AI app to use it.${env}`;
  }
  if (b.check && isCredentialId(b.check)) {
    const r = await outside.check(b.check);
    checks.set(b.check, r.state);
    if (r.state !== "works") throw new Error(r.message);
    return r.message;
  }
  if (b.client && setup) {
    if (!clientStatus().some((c) => c.name === b.client)) throw new Error("that app was not found on this computer");
    const log = configure(b.connect ? setup.command : null, setup.skill, b.client);
    if (log.some((l) => /skipped|could not/.test(l))) throw new Error(log.join(" · "));
    return b.connect ? `${b.client} connected. Restart it to start using Mod Atlas.` : `${b.client} disconnected.`;
  }
  if (b.prefs) { saveConfig({ novelty: Math.max(0, Math.min(1, Number(b.prefs.novelty) || 0)), allowNsfw: !!b.prefs.allowNsfw, exclude: b.prefs.exclude.map(String).slice(0, 500) }); return "Preferences saved."; }
  throw new Error("nothing to change");
}

/** The setup screen. Listens on this computer only; the address carries a one-time secret. */
export async function serveUi(port = 0, setup?: Setup, idleMs = 0, outside = OUTSIDE): Promise<{ url: string; server: Server }> {
  const key = randomBytes(24).toString("base64url");
  let own = "", seen = Date.now();
  const checks: Checks = new Map();
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const k = Buffer.from(u.searchParams.get("k") ?? "");
    const json = (c: number, o: object): void => { res.writeHead(c, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(o)); };
    if (req.headers.host !== own || k.length !== key.length || !timingSafeEqual(k, Buffer.from(key)) || (req.headers.origin && req.headers.origin !== `http://${own}`)) return json(403, { error: "open the exact address printed by mod-atlas ui" });
    seen = Date.now();
    if (req.method === "GET" && u.pathname === "/ping") return json(200, {});
    if (req.method === "GET" && u.pathname === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" }).end(PAGE); return; }
    if (u.pathname !== "/api") return json(404, { error: "not found" });
    if (req.method === "GET") return json(200, state(checks, setup));
    if (req.method !== "POST" || !/^application\/json/.test(req.headers["content-type"] ?? "")) return json(405, { error: "unsupported request" });
    let body = "";
    req.on("data", (d: Buffer) => { body += d; if (body.length > 100_000) req.destroy(); });
    req.on("end", () => void (async () => {
      try {
        const b = JSON.parse(body) as Request;
        if (b.finish) { res.on("finish", () => { server.close(); server.closeAllConnections(); }); return json(200, { message: "Setup finished." }); }
        json(200, { message: await apply(b, checks, outside, setup) });
      } catch (e) { json(400, { error: (e as Error).message }); }
    })());
  });
  await new Promise<void>((r, j) => { server.once("error", j); server.listen(port, "127.0.0.1", r); });
  own = `127.0.0.1:${(server.address() as { port: number }).port}`;
  if (idleMs) {
    const timer = setInterval(() => { if (Date.now() - seen > idleMs) { server.close(); server.closeAllConnections(); } }, Math.min(idleMs, 10_000));
    server.on("close", () => clearInterval(timer));
  }
  return { url: `http://${own}/?k=${key}`, server };
}
