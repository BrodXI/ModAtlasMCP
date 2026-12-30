// Builds the standalone program into build/app. Needs Node 25.5 or newer, which becomes the runtime inside it.
//   On Windows: "mod-atlas.exe" (command line and MCP server) and "Mod Atlas.exe" (the same, without a console).
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { windowless } from "./pe.mjs";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 25 || (major === 25 && minor < 5)) throw new Error(`packaging needs Node 25.5 or newer, this is ${process.version}`);
const win = process.platform === "win32";
const out = "build/app", exe = `${out}/mod-atlas${win ? ".exe" : ""}`;
rmSync("build", { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// A program's embedded script is CommonJS, so import.meta.url is rebuilt from __filename.
await build({
  entryPoints: ["src/cli.ts"], outfile: "build/sea.cjs", bundle: true, platform: "node", target: "node22", format: "cjs", legalComments: "none", minifySyntax: true,
  define: { "import.meta.url": "__url" },
  banner: { js: "const __url = require('node:url').pathToFileURL(__filename).href;" },
});
writeFileSync("build/sea.json", JSON.stringify({ main: "build/sea.cjs", output: exe, disableExperimentalSEAWarning: true, useCodeCache: true }));
execFileSync(process.execPath, ["--build-sea", "build/sea.json"], { stdio: "inherit" });
chmodSync(exe, 0o755);
if (win) writeFileSync(`${out}/Mod Atlas.exe`, windowless(readFileSync(exe)));

cpSync("skill", `${out}/skill`, { recursive: true });
for (const f of ["README.md", "LICENSE", "NOTICE.md", "dist/THIRD_PARTY_LICENSES.md", "installer/mod-atlas.ico"]) cpSync(f, `${out}/${f.split("/").pop()}`);
// The Node runtime is redistributed inside the program, so its licence travels with it.
const licence = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`);
if (!licence.ok) throw new Error(`could not fetch the Node licence: ${licence.status}`);
writeFileSync(`${out}/NODE_LICENSE.txt`, await licence.text());
console.log(`built ${exe}`);
