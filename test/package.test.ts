import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { serveUi } from "../src/ui.ts";
import { appRoot, isApp, serverCommand } from "../src/util/app.ts";
// @ts-expect-error plain JavaScript build helper
import { windowless } from "../scripts/pe.mjs";

test("AI apps are given the console program, also when the windowless app connects them", () => {
  const dir = join("C:", "Programs", "ModAtlas"), app = join(dir, "Mod Atlas.exe"), cli = join(dir, "mod-atlas.exe");
  assert.ok(isApp(app) && !isApp(cli));
  assert.deepEqual(serverCommand("unused", app, true), { command: cli, args: [] });
  assert.deepEqual(serverCommand("unused", cli, true), { command: cli, args: [] });
  assert.deepEqual(serverCommand("server.mjs", "node", false), { command: "node", args: ["server.mjs"] });
  assert.equal(appRoot("unused", cli, true), dir);
  assert.equal(appRoot(join(dir, "dist", "mod-atlas.mjs"), "node", false), dir);
});

test("the app copy of the program is marked windowless", () => {
  const exe = Buffer.alloc(512);
  exe.write("MZ"); exe.writeUInt32LE(128, 0x3c); exe.write("PE", 128); exe.writeUInt16LE(3, 128 + 92);
  assert.equal(windowless(exe).readUInt16LE(128 + 92), 2);
  assert.equal(exe.readUInt16LE(128 + 92), 3);
  assert.throws(() => windowless(Buffer.from("#!/bin/sh".padEnd(64))), /not a Windows/);
});

test("a setup window that goes quiet stops the app; one that pings stays", async () => {
  const { url, server } = await serveUi(0, undefined, 300);
  let closed = false;
  server.on("close", () => { closed = true; });
  const ping = url.replace("/?", "/ping?");
  for (let i = 0; i < 5; i++) { assert.equal((await fetch(ping, { headers: { connection: "close" } })).status, 200); await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(closed, false);
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(closed, true);
});
