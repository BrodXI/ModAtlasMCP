/**
 * MCP smoke test of a built bundle over stdio, plus a tool-compatibility check against another bundle.
 * Usage: node scripts/live/smoke.ts <bundle.mjs> [baseline-bundle.mjs]
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const [bundle, base] = process.argv.slice(2);
async function open(path: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !/^(MODIO|CURSEFORGE|STEAM|NEXUS|GITHUB|GITLAB)_/.test(k))) as Record<string, string>;
  env.MODATLAS_HOME = mkdtempSync(join(tmpdir(), "atlas-smoke-"));
  const c = new Client({ name: "smoke", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [resolve(path), "serve"], env, stderr: "ignore" }));
  return c;
}
const c = await open(bundle!);
const tools = (await c.listTools()).tools;
console.log("tools", tools.length, tools.map((t) => t.name).join(","));
if (base) {
  const b = await open(base);
  const old = (await b.listTools()).tools;
  const gone = old.flatMap((o) => {
    const n = tools.find((t) => t.name === o.name);
    if (!n) return [`tool ${o.name}`];
    const have = (n.inputSchema.properties ?? {}) as Record<string, { enum?: string[] }>;
    const need = new Set((n.inputSchema.required ?? []) as string[]);
    return [
      ...Object.entries((o.inputSchema.properties ?? {}) as Record<string, { enum?: string[] }>).flatMap(([k, v]) => !have[k] ? [`${o.name}.${k}`] : (v.enum ?? []).filter((e) => !have[k]!.enum?.includes(e)).map((e) => `${o.name}.${k}=${e}`)),
      ...[...need].filter((k) => !((o.inputSchema.required ?? []) as string[]).includes(k)).map((k) => `${o.name}.${k} newly required`),
    ];
  });
  console.log("compatibility:", gone.length ? "BROKEN " + gone.join(", ") : `all ${old.length} earlier tools and arguments still accepted`);
  await b.close();
}
const calls: [string, Record<string, unknown>][] = [
  ["search_mods", { query: "Sodium", game: "Minecraft", providers: ["modrinth"], limit: 3 }],
  ["search_mods", { query: "Menyoo", game: "GTA V", providers: ["gta5mods"], limit: 3 }],
  ["search_mods", { query: "ArcCW", game: "Garry's Mod", providers: ["steam"], limit: 3 }],
  ["manage_providers", { action: "inspect", provider: "steam", operation: "collection", provider_args: { locator: "3704649846", limit: 3 } }],
  ["manage_providers", { action: "inspect", provider: "steam", operation: "collection", provider_args: { locator: "3850430107", limit: 3 } }],
  ["manage_providers", { action: "inspect", provider: "modrinth", operation: "versions", provider_args: { locator: "AANobbMI", limit: 2 } }],
  ["manage_providers", { action: "inspect", provider: "thunderstore", game: "Lethal Company", operation: "versions", provider_args: { locator: "lethal-company/notnotnotswipez-MoreCompany", limit: 2 } }],
];
for (const [name, args] of calls) {
  const r = await c.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  const text = (r.content as { text: string }[])[0]!.text;
  console.log(`\n--- ${name} ${JSON.stringify(args)} ${r.isError ? "ERROR" : "ok"} ${Buffer.byteLength(text)}B\n${text.slice(0, 500)}`);
}
await c.close();
process.exit(0);
