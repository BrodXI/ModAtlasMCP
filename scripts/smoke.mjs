// Starts a built server the way an AI app does and lists its tools. Usage: node scripts/smoke.mjs <command> [args]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [command, ...args] = process.argv.slice(2);
const client = new Client({ name: "smoke", version: "1" });
await client.connect(new StdioClientTransport({ command, args }));
const { tools } = await client.listTools();
const r = await client.callTool({ name: "manage_providers", arguments: {} });
await client.close();
if (!tools.some((t) => t.name === "search_mods") || r.isError) throw new Error("server answered, but not as expected");
console.log(`ok: ${tools.length} tools, ${client.getServerVersion()?.version}`);
