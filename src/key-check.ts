import { getCredential, type CredentialId } from "./credentials.ts";
import { validateCurseforgeCredential } from "./providers/curseforge.ts";
import { validateConfiguredModio } from "./providers/modio-auth.ts";
import { ProviderError } from "./types.ts";
import { rawFetch } from "./util/http.ts";

/** Asks each site whether the saved key works. One small read per site; nothing is cached or changed. */
export interface KeyCheck { state: "works" | "rejected" | "unknown"; message: string }
const NAMES: Record<CredentialId, string> = { curseforge: "CurseForge", modio: "mod.io", steam: "Steam", nexus: "Nexus Mods", github: "GitHub", gitlab: "GitLab" };

interface Probe { url: string; header: (key: string) => Record<string, string>; rejects: number[] }
const PROBES: Record<Exclude<CredentialId, "curseforge" | "modio">, Probe> = {
  // Steam answers 403, not 401, to a key it does not know.
  steam: { url: "https://api.steampowered.com/IPublishedFileService/QueryFiles/v1/?appid=108600&numperpage=1", header: (k) => ({ "x-webapi-key": k }), rejects: [401, 403] },
  nexus: { url: "https://api.nexusmods.com/v1/users/validate.json", header: (k) => ({ apikey: k, "application-name": "ModAtlas", "application-version": "0.2.0" }), rejects: [401] },
  github: { url: "https://api.github.com/user", header: (k) => ({ authorization: `Bearer ${k}` }), rejects: [401] },
  gitlab: { url: "https://gitlab.com/api/v4/personal_access_tokens/self", header: (k) => ({ "private-token": k }), rejects: [401] },
};

export async function checkKey(id: CredentialId, signal = AbortSignal.timeout(15_000)): Promise<KeyCheck> {
  const name = NAMES[id];
  const works: KeyCheck = { state: "works", message: `${name} accepted the key. It works.` };
  const rejected: KeyCheck = { state: "rejected", message: `${name} rejected this key. Copy the whole key again and save it.` };
  const unknown = (why: string): KeyCheck => ({ state: "unknown", message: `Could not check the key with ${name}: ${why}. It is saved; try Check key later.` });
  try {
    const key = getCredential(id);
    if (!key) return { state: "unknown", message: `No ${name} key is saved.` };
    if (id === "curseforge") return (await validateCurseforgeCredential({ signal })).status === "valid" ? works : rejected;
    if (id === "modio") { await validateConfiguredModio(signal); return works; }
    const p = PROBES[id];
    const res = await rawFetch(p.url, { private: true, headers: p.header(key), retries: 0, signal });
    await res.body?.cancel().catch(() => {});
    return works;
  } catch (e) {
    const err = e instanceof ProviderError ? e : null;
    // mod.io reports refusals as "auth" too, including an expired or malformed saved token.
    if (err?.kind === "auth" && (id === "curseforge" || id === "modio" ? !/rate limit/i.test(err.message) : PROBES[id].rejects.includes(err.status ?? 0) && !/rate limit/i.test(err.message))) return rejected;
    return unknown(err?.kind === "rate_limit" ? "the site is limiting requests" : err?.kind === "timeout" || err?.kind === "down" ? "no connection to the site" : "the site gave an unexpected answer");
  }
}
