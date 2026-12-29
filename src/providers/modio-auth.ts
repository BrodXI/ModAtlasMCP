import { createHmac, randomBytes } from "node:crypto";
import { credentialSource, getCredential, removeCredential, setCredential } from "../credentials.ts";
import { ProviderError } from "../types.ts";
import { rawFetch, readCapped, type ReqOptions } from "../util/http.ts";

/** Local service contract, never an MCP input/output. expiresAt is epoch seconds. */
export interface ModioAuth { kind: "apiKey" | "bearer"; value: string; expiresAt?: number }
export type ModioAuthStatus = {
  state: "missing" | "configured" | "expired" | "invalid";
  method: ModioAuth["kind"] | null; source: "environment" | "stored" | "missing"; expiresAt: number | null;
};
const now = () => Math.floor(Date.now() / 1000);
const authError = (message: string) => new ProviderError("auth", message);
const secretPattern = /^[A-Za-z0-9._~+/=-]{1,8192}$/;
const apiKeyPattern = /^[a-z0-9]{32}$/i;
function checked(x: ModioAuth): ModioAuth {
  if (!x || !["bearer", "apiKey"].includes(x.kind) || typeof x.value !== "string" ||
    !(x.kind === "apiKey" ? apiKeyPattern : secretPattern).test(x.value) ||
    (x.expiresAt !== undefined && (!Number.isSafeInteger(x.expiresAt) || x.expiresAt < 1))) throw authError("Malformed mod.io credential.");
  return x;
}
function configured(): ModioAuth | null {
  const raw = getCredential("modio");
  if (!raw) return null;
  if (process.env.MODIO_ACCESS_TOKEN?.trim()) return checked({ kind: "bearer", value: raw });
  if (raw.startsWith("{")) {
    let data: ModioAuth;
    try { data = JSON.parse(raw) as ModioAuth; } catch { throw authError("Malformed stored mod.io credential."); }
    return checked(data);
  }
  if (raw.startsWith("bearer:")) return checked({ kind: "bearer", value: raw.slice(7) });
  if (raw.startsWith("key:")) return checked({ kind: "apiKey", value: raw.slice(4) });
  // Older installations accepted both forms in MODIO_API_KEY. Prefer explicit labels for ambiguous tokens.
  return checked({ kind: apiKeyPattern.test(raw) ? "apiKey" : "bearer", value: raw });
}
export function getModioAuth(): ModioAuth | null {
  const c = configured();
  if (c?.expiresAt !== undefined && c.expiresAt <= now()) throw authError("mod.io token has expired; renew it or use a read-only credential.");
  return c;
}
export function getModioAuthStatus(): ModioAuthStatus {
  const source = credentialSource("modio");
  try {
    const c = configured();
    return { state: !c ? "missing" : c.expiresAt !== undefined && c.expiresAt <= now() ? "expired" : "configured",
      method: c?.kind ?? null, source, expiresAt: c?.expiresAt ?? null };
  } catch { return { state: "invalid", method: null, source, expiresAt: null }; }
}
const salt = randomBytes(32);
export const authScope = (auth: ModioAuth): string =>
  createHmac("sha256", salt).update(auth.kind).update("\0").update(auth.value).digest("hex");
export function modioApiOrigin(raw: string = process.env.MODIO_API_ORIGIN ?? "https://api.mod.io"): string {
  // Use only the provider's official production API hosts. No credentials, query, port, fragment, or user path.
  if (!/^https:\/\/(?:api\.mod\.io|[gu]-[1-9]\d{0,15}\.modapi\.io)(?:\/v1)?\/?$/i.test(raw)) {
    throw new ProviderError("unsupported", "Invalid mod.io API origin; copy your HTTPS game or user API path from the mod.io dashboard.");
  }
  return new URL(raw).origin;
}
export function saveModioCredential(c: ModioAuth): string {
  checked(c);
  if (c.expiresAt && c.expiresAt <= now()) throw authError("Refusing to save an expired mod.io credential.");
  return setCredential("modio", JSON.stringify({ kind: c.kind, value: c.value, expiresAt: c.expiresAt }));
}
/** Local removal only; an environment override remains until its owner removes it. Does not revoke upstream. */
export const removeModioCredential = (): void => removeCredential("modio");

async function smallPrivateJson(url: URL, options: ReqOptions): Promise<Record<string, unknown>> {
  const opts = { ...options, retries: 0, ttl: 0, private: true, timeout: 8000 };
  try {
    const res = await rawFetch(url.href, opts);
    const data: unknown = JSON.parse(Buffer.from(await readCapped(res, 256 * 1024)).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
    return data as Record<string, unknown>;
  } catch (e) {
    if (e instanceof ProviderError) {
      if (e.status === 401) throw new ProviderError("auth", "mod.io rejected the credential or code (invalid, expired, or revoked).", 401);
      if (e.status === 403) throw new ProviderError("auth", "mod.io denied this credential permission for this endpoint.", 403);
      if (e.status === 422) throw new ProviderError("auth", "mod.io rejected the sign-in request; verify the email, code and client settings.", 422);
      throw new ProviderError(e.kind, "mod.io authentication service could not complete the request.", e.status);
    }
    throw new ProviderError("bad_response", "mod.io returned an invalid authentication response.");
  }
}
/** Validate the credential without consuming profile information or making account changes. */
export async function validateModioCredential(c: ModioAuth, signal?: AbortSignal): Promise<{ state: "valid"; method: ModioAuth["kind"] }> {
  checked(c);
  if (c.expiresAt && c.expiresAt <= now()) throw authError("mod.io token has expired.");
  const url = new URL("/v1/games", modioApiOrigin()); url.searchParams.set("_limit", "1");
  if (c.kind === "apiKey") url.searchParams.set("api_key", c.value);
  const result = await smallPrivateJson(url, { headers: c.kind === "bearer" ? { authorization: "Bearer " + c.value } : {}, signal });
  if (!Array.isArray(result.data)) throw new ProviderError("bad_response", "mod.io validation did not return a games page.");
  return {state: "valid", method: c.kind};
}
export async function validateConfiguredModio(signal?: AbortSignal) {
  const c = getModioAuth();
  if (!c) throw authError("No mod.io credential configured.");
  return validateModioCredential(c, signal);
}
async function exchange(url: URL, data: URLSearchParams, signal?: AbortSignal) {
  return smallPrivateJson(url, { method: "POST", body: data.toString(), headers: { "content-type": "application/x-www-form-urlencoded" }, signal });
}
function takeToken(reply: Record<string, unknown>): ModioAuth {
  if (typeof reply.access_token !== "string") throw new ProviderError("bad_response", "mod.io did not return an access token.");
  if (reply.token_type !== undefined && (typeof reply.token_type !== "string" || reply.token_type.toLowerCase() !== "bearer")) throw new ProviderError("bad_response", "Unsupported mod.io token type.");
  const absolute = Number(reply.date_expires ?? 0);
  const relative = Number(reply.expires_in ?? 0);
  const expiresAt = absolute || (relative ? now() + relative : undefined);
  if (!expiresAt || !Number.isSafeInteger(expiresAt) || expiresAt <= now()) throw new ProviderError("bad_response", "mod.io returned no usable token lifetime.");
  return checked({ kind: "bearer", value: reply.access_token, expiresAt });
}
function gameOrigin(gameId: number): string {
  if (!Number.isSafeInteger(gameId) || gameId < 1) throw authError("Invalid mod.io game ID.");
  return modioApiOrigin("https://g-" + gameId + ".modapi.io");
}
/** Explicit local UI operation only. The user must request this email, having seen the ToS/privacy links and broader default email-token scope. */
export async function requestModioEmailCode(opts: {gameId: number; apiKey: string; email: string; consent: true}, signal?: AbortSignal) {
  if (opts.consent !== true || !apiKeyPattern.test(opts.apiKey) || !/^[^@\s\u0000-\u001f]+@[^@\s\u0000-\u001f]+\.[^@\s\u0000-\u001f]+$/.test(opts.email) || opts.email.length > 254)
    throw authError("Email sign-in requires explicit consent, a game API key and a valid email.");
  const origin = gameOrigin(opts.gameId), key = opts.apiKey, email = opts.email;
  function endpoint(step: "emailrequest" | "emailexchange") { const u = new URL("/v1/oauth/" + step, origin); u.searchParams.set("api_key", key); return u; }
  const sent = await exchange(endpoint("emailrequest"), new URLSearchParams({ email }), signal);
  // REST's documented Message Object is HTTP 200 with {code:201,message:...}; newer
  // envelopes can also carry success:true. Never return provider text: it may echo the email.
  if (![200, 201].includes(Number(sent.code)) || sent.success === false ||
    !(sent.success === true || (typeof sent.message === "string" && sent.message.trim().length > 0)))
    throw new ProviderError("bad_response", "mod.io did not confirm the email request.");
  const started = now(); let used = false;
  return { async exchange(code: string, signal?: AbortSignal): Promise<{stored: true; expiresAt: number}> {
    if (used || now()-started >= 600) throw authError("This local sign-in session ended. Request a new code.");
    if (!/^[a-z0-9]{4,32}$/i.test(code)) throw authError("Invalid mod.io security-code format.");
    used = true;
    const token = takeToken(await exchange(endpoint("emailexchange"), new URLSearchParams({ email, security_code: code, date_expires: String(now()+86400) }), signal));
    saveModioCredential(token);
    return { stored: true, expiresAt: token.expiresAt! };
  }};
}
/** Optional confidential-backend flow for a studio with a registered game and HTTPS callback.
 * Never distribute clientSecret in a desktop binary. No browser or server is launched by this library.
 * PATs and email tokens do not use this grant. No refresh token is kept; on expiry users sign in again.
 */
export function beginModioOAuth(opts: {gameId: number; clientId: string; clientSecret: string; redirectUri: string; persistForSession: (token: ModioAuth) => void | Promise<void>}) {
  const origin = gameOrigin(opts.gameId), {clientId, clientSecret, redirectUri, persistForSession} = opts;
  if (typeof persistForSession !== "function") throw authError("A per-user confidential credential store is required.");
  let redirect: URL; try { redirect = new URL(redirectUri); } catch { throw authError("Invalid registered redirect URI."); }
  if (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.hash || redirect.search || !/^\d{1,20}$/.test(clientId) || !secretPattern.test(clientSecret))
    throw authError("A registered HTTPS redirect URI and confidential mod.io client are required.");
  const state = randomBytes(32).toString("base64url"), started = now(); let used = false;
  const query = new URLSearchParams({ client_id: clientId, grant_type: "authorization_code", response_type: "code", scope: "read", redirect_uri: redirectUri, state });
  return { authorizeUrl: "https://mod.io/authorize?" + query, async finish(callback: string, signal?: AbortSignal) {
    let u: URL; try { u = new URL(callback); } catch { throw authError("Invalid OAuth callback."); }
    if (used || now() - started >= 600 || u.origin !== redirect.origin || u.pathname !== redirect.pathname ||
      u.username || u.password || u.hash || u.searchParams.getAll("state").length !== 1 || u.searchParams.get("state") !== state ||
      u.searchParams.getAll("code").length !== 1 || !secretPattern.test(u.searchParams.get("code") ?? "")) throw authError("Missing, invalid or expired OAuth callback.");
    used = true;
    const token = takeToken(await exchange(new URL("/v1/oauth/token", origin), new URLSearchParams({
      grant_type: "authorization_code", client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code: u.searchParams.get("code")!,
    }), signal));
    await persistForSession(token);
    return { stored: true, expiresAt: token.expiresAt! };
  }};
}
