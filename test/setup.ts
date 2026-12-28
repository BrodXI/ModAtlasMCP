import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
/** Imported first by every test file, so nothing touches the real data folder. */
process.env.MODATLAS_HOME = mkdtempSync(join(tmpdir(), "mod-atlas-test-"));
for (const k of Object.keys(process.env)) if (/^(CURSEFORGE|NEXUS|STEAM|MODIO|GITHUB|GITLAB)/.test(k)) delete process.env[k];
export const home = process.env.MODATLAS_HOME;
