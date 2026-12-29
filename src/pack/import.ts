import type { Pack } from "./model.ts";
import { importMrpack, isMrpack } from "./mrpack.ts";
import { profileImporter } from "./thunderstore-profile.ts";
import { workshopImporter } from "./workshop.ts";

export interface ImportOptions { signal?: AbortSignal; onProgress?: (note: string, done?: number, total?: number) => void }
export interface Importer {
  /** What the person can pass, for the error message when nothing accepts a source. */
  label: string;
  accepts(source: string): boolean;
  /** Resolves, checks and saves the pack. */
  run(source: string, o: ImportOptions): Promise<Pack>;
}
/** Tried in order; the first one that accepts the source runs. */
export const importers: Importer[] = [workshopImporter, { label: ".mrpack file", accepts: isMrpack, run: importMrpack }, profileImporter];

export async function importPack(source: string, o: ImportOptions = {}): Promise<Pack> {
  const s = source.trim();
  const i = importers.find((x) => x.accepts(s));
  if (!i) throw new Error(`cannot import that source. Pass a ${importers.map((x) => x.label).join(", or a ")}.`);
  return i.run(s, o);
}
