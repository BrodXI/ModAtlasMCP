import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { serveHttp } from "../src/http.ts";

const token = "0123456789abcdef0123";
async function start(port = 0) {
  const server = await serveHttp({ port, host: "127.0.0.1", token });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const post = async (body: object, session?: string) => {
    const r = await fetch(url, { method: "POST", body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", connection: "close", ...(session ? { "mcp-session-id": session } : {}) } });
    await r.text();
    return r;
  };
  const open = async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2026-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    assert.equal(r.status, 200);
    return r.headers.get("mcp-session-id")!;
  };
  const ping = async (session: string) => (await post({ jsonrpc: "2.0", id: 2, method: "ping" }, session)).status;
  const stop = () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); });
  return { url, post, open, ping, stop, port: (server.address() as AddressInfo).port };
}

test("http: reconnecting without ending sessions never locks new clients out", async () => {
  const s = await start();
  try {
    const ids: string[] = [];
    for (let i = 0; i < 32; i++) ids.push(await s.open());
    assert.equal(await s.ping(ids[0]!), 200);
    const extra = await s.open();
    assert.equal(await s.ping(extra), 200);
    assert.equal(await s.ping(ids[0]!), 200, "a recently used session is kept");
    assert.equal(await s.ping(ids[1]!), 404, "the least recently used one made room");
  } finally { await s.stop(); }
});

test("http: an idle session survives another client connecting", async (t) => {
  const s = await start();
  try {
    const first = await s.open();
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 3600_000 });
    await s.open();
    assert.equal(await s.ping(first), 200);
  } finally { await s.stop(); }
});

test("http: a request that opens no session, and an open event stream, cost nobody their session", async () => {
  const s = await start();
  const stream = new AbortController();
  try {
    const ids: string[] = [];
    for (let i = 0; i < 32; i++) ids.push(await s.open());
    assert.equal((await s.post({ jsonrpc: "2.0", id: 3, method: "tools/list" })).status, 400);
    assert.equal(await s.ping(ids[0]!), 200);
    const events = await fetch(s.url, { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream", "mcp-session-id": ids[1]! }, signal: stream.signal });
    assert.equal(events.status, 200);
    for (let i = 0; i < 32; i++) await s.open();
    assert.equal(await s.ping(ids[1]!), 200);
  } finally { stream.abort(); await s.stop(); }
});

test("http: after a server restart an old session gets 404 and a new one works", async () => {
  const a = await start();
  const old = await a.open();
  await a.stop();
  const b = await start(a.port);
  try {
    assert.equal(await b.ping(old), 404);
    assert.equal(await b.ping(await b.open()), 200);
  } finally { await b.stop(); }
});
