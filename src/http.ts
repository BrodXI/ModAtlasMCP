import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer as nodeServer, type IncomingMessage, type Server } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.ts";

const same = (a: string, b: string): boolean => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
/** Streamable HTTP with a mandatory bearer token. Binds to this computer unless told otherwise. */
export function serveHttp(o: { port: number; host: string; token: string; allowedHosts?: string[] }): Promise<Server> {
  type Session = { t: StreamableHTTPServerTransport; at: number; busy: number };
  const sessions = new Map<string, Session>();
  // Clients often reconnect without ending the old session, and an idle one may still come back. So a session
  // is dropped only when a new one needs the room: idle before busy, oldest first. Its client then gets 404.
  const makeRoom = (keep: string): void => {
    while (sessions.size > 32) {
      const [k, v] = [...sessions].filter(([k]) => k !== keep).sort((a, b) => Math.sign(a[1].busy) - Math.sign(b[1].busy) || a[1].at - b[1].at)[0]!;
      sessions.delete(k);
      void v.t.close();
    }
  };
  const local = ["127.0.0.1", "localhost", "[::1]", ...(o.allowedHosts ?? [])];
  const authorised = (r: IncomingMessage): boolean => { const h = r.headers.authorization ?? ""; return h.startsWith("Bearer ") && same(h.slice(7), o.token); };
  const srv = nodeServer((req, res) => {
    const end = (code: number, msg: string): void => { res.writeHead(code, { "content-type": "application/json", ...(code === 401 ? { "www-authenticate": "Bearer" } : {}) }).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: msg } })); };
    void (async () => {
      // Checking Host and Origin stops a web page from reaching this server through the user's browser.
      const host = (req.headers.host ?? "").replace(/:\d+$/, "");
      if (!local.includes(host)) return end(403, "host not allowed");
      if (req.headers.origin) { let ok = false; try { ok = local.includes(new URL(req.headers.origin).hostname); } catch { /* malformed */ } if (!ok) return end(403, "origin not allowed"); }
      if (!authorised(req)) return end(401, "missing or wrong bearer token");
      if (new URL(req.url ?? "/", "http://x").pathname !== "/mcp") return end(404, "use /mcp");
      const id = req.headers["mcp-session-id"];
      let s = typeof id === "string" ? sessions.get(id) : undefined;
      if (id && !s) return end(404, "unknown session");
      if (!s) {
        const t = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomBytes(18).toString("base64url"), onsessioninitialized: (sid) => { sessions.set(sid, s!); makeRoom(sid); } });
        t.onclose = () => { if (t.sessionId) sessions.delete(t.sessionId); };
        await createServer().connect(t as never);
        s = { t, at: Date.now(), busy: 0 };
      }
      const used = s;
      used.at = Date.now();
      // A request or an open event stream counts as use until its response closes.
      used.busy++;
      res.once("close", () => { used.busy--; used.at = Date.now(); });
      await used.t.handleRequest(req, res);
    })().catch((e: Error) => { if (!res.headersSent) end(500, e.message); else res.end(); });
  });
  return new Promise((r, j) => { srv.once("error", j); srv.listen(o.port, o.host, () => r(srv)); });
}
