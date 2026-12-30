import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { checkKey } from "../src/key-check.ts";
import { resetHosts } from "../src/util/http.ts";
import { serveUi } from "../src/ui.ts";

process.env.MODATLAS_HOME = mkdtempSync(join(tmpdir(), "ma-keys-"));
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetHosts(); for (const v of ["STEAM_API_KEY", "NEXUS_API_KEY", "GITHUB_TOKEN", "GITLAB_TOKEN"]) delete process.env[v]; });
const answer = (status: number, body = "{}"): void => { globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch; };

test("a key is reported as working, rejected or unchecked from the site's own answer", async () => {
  for (const [id, env, refused] of [["steam", "STEAM_API_KEY", 403], ["nexus", "NEXUS_API_KEY", 401], ["github", "GITHUB_TOKEN", 401], ["gitlab", "GITLAB_TOKEN", 401]] as const) {
    process.env[env] = "secret-value";
    answer(200); assert.equal((await checkKey(id)).state, "works", id);
    answer(refused); const r = await checkKey(id);
    assert.equal(r.state, "rejected", id);
    assert.doesNotMatch(r.message, /secret-value/);
    answer(429); assert.equal((await checkKey(id)).state, "unknown", id);
    resetHosts();
    globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
    assert.match((await checkKey(id)).message, /no connection/, id);
    resetHosts();
  }
});

test("GitHub's rate limit answer is not mistaken for a bad token", async () => {
  process.env.GITHUB_TOKEN = "secret-value";
  answer(403, "API rate limit exceeded");
  assert.equal((await checkKey("github")).state, "unknown");
});

test("the setup page checks keys and opens only known key pages", async () => {
  const opened: string[] = [];
  const { url, server } = await serveUi(0, undefined, 0, { open: (u) => opened.push(u), check: async () => ({ state: "rejected", message: "Steam rejected this key." }) });
  const api = url.replace("/?", "/api?");
  const post = async (b: object): Promise<{ status: number; body: { message?: string; error?: string } }> => { const r = await real(api, { method: "POST", headers: { "content-type": "application/json", connection: "close" }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() as { message?: string; error?: string } }; };
  assert.equal((await post({ openKey: "nexus" })).status, 200);
  assert.equal((await post({ openKey: "https://example.com" })).status, 400);
  assert.deepEqual(opened, ["https://www.nexusmods.com/users/myaccount?tab=api+access"]);
  assert.match((await post({ check: "steam" })).body.error!, /rejected/);
  const state = await (await real(api, { headers: { connection: "close" } })).json() as { providers: { id: string; check: string | null }[] };
  assert.equal(state.providers.find((p) => p.id === "steam")!.check, "rejected");
  server.close(); server.closeAllConnections();
});
