import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
// One self-contained file: installing needs Node and nothing from npm.
const r = await build({
  entryPoints: ["src/cli.ts"], outfile: "dist/mod-atlas.mjs", bundle: true, platform: "node", target: "node22", format: "esm", metafile: true, legalComments: "none", minifySyntax: true,
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
// Licence texts of everything that ended up in the bundle travel with it.
const pk = new Set(Object.keys(r.metafile.inputs).map((f) => /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f)?.[1]).filter(Boolean));
const out = [...pk].sort().map((p) => {
  const j = JSON.parse(readFileSync(`node_modules/${p}/package.json`, "utf8"));
  let text = "";
  for (const n of ["LICENSE", "LICENSE.md", "LICENSE.txt", "license", "LICENCE"]) { try { text = readFileSync(`node_modules/${p}/${n}`, "utf8").trim(); break; } catch { /* try next */ } }
  return `## ${p} ${j.version} (${j.license})\n\n${text}`;
});
writeFileSync("dist/THIRD_PARTY_LICENSES.md", `# Bundled packages\n\n${out.join("\n\n---\n\n")}\n`);
console.log(`dist/mod-atlas.mjs ${(Object.values(r.metafile.outputs)[0].bytes / 1024).toFixed(0)} KB, ${pk.size} packages`);
