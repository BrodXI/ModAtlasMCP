import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { loadConfig, saveConfig } from "./config.ts";
import { credentialSource, CREDENTIALS, isCredentialId, removeCredential, setCredential } from "./credentials.ts";
import { PROVIDERS, usable } from "./providers/index.ts";

/** One-page settings screen. Listens on this computer only; the address carries a one-time secret. */
const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mod Atlas settings</title>
<style>:root{color-scheme:light dark;--line:color-mix(in srgb,currentColor 18%,transparent);--dim:color-mix(in srgb,currentColor 65%,transparent)}body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2.5rem auto;padding:0 1rem}h1{font-size:1.5rem;margin:0}h2{font-size:1.1rem;margin:2.2rem 0 .3rem}p{margin:.2rem 0;color:var(--dim)}.row{display:grid;grid-template-columns:1fr auto;gap:.2rem 1rem;padding:.8rem 0;border-top:1px solid var(--line)}.row p{grid-column:1/-1;font-size:.9rem}.state{font-size:.9rem}form{grid-column:1/-1;display:flex;gap:.5rem;flex-wrap:wrap}input:not([type=checkbox]):not([type=range]),textarea{font:inherit;padding:.4rem .5rem;border:1px solid var(--line);border-radius:4px;background:transparent;color:inherit;flex:1;min-width:12rem}button{font:inherit;padding:.4rem .9rem;border:1px solid var(--line);border-radius:4px;background:transparent;color:inherit;cursor:pointer}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid Highlight;outline-offset:1px}textarea{width:100%;box-sizing:border-box;min-height:5rem}#msg{position:sticky;top:0;background:Canvas;padding:.4rem 0;min-height:1.5rem}</style>
<h1>Mod Atlas settings</h1><div id="msg" role="status"></div>
<h2>Providers</h2><div id="prov"></div>
<h2>Preferences</h2><div class="row"><label for="nov">Prefer little-known mods</label><output id="novv"></output><form><input id="nov" type="range" min="0" max="1" step="0.05" style="flex:1"></form></div>
<div class="row"><label for="nsfw">Include adult-tagged mods</label><input id="nsfw" type="checkbox"></div>
<div class="row"><label for="ex">Never recommend</label><p>One mod id or word per line.</p><form><textarea id="ex"></textarea></form></div><button id="save">Save preferences</button>
<script>const $=i=>document.getElementById(i),say=t=>$('msg').textContent=t;const api=async(m,b)=>{const r=await fetch('api'+location.search,{method:m,headers:{'content-type':'application/json'},body:b&&JSON.stringify(b)});const j=await r.json();if(!r.ok)throw Error(j.error);return j};
const el=(t,p={},...c)=>{const e=Object.assign(document.createElement(t),p);e.append(...c);return e};
async function load(){const s=await api('GET');$('prov').replaceChildren(...s.providers.map(p=>{const box=el('input',{type:'checkbox',checked:!p.disabled});box.onchange=()=>act({toggle:p.id,on:box.checked});const row=el('div',{className:'row'},el('label',{},box,' '+p.label),el('span',{className:'state',textContent:p.state}),el('p',{textContent:p.coverage}));if(p.credential){const i=el('input',{type:'password',autocomplete:'off',placeholder:p.credLabel,ariaLabel:p.credLabel});const f=el('form',{},i,el('button',{textContent:'Save key'}));f.onsubmit=e=>{e.preventDefault();act({credential:p.credential,value:i.value})};if(p.source==='stored'){const d=el('button',{type:'button',textContent:'Remove key'});d.onclick=()=>act({credential:p.credential,value:null});f.append(d)}const a=el('a',{href:p.credUrl,target:'_blank',rel:'noreferrer',textContent:'Get a key'});f.append(a);row.append(f)}return row}));$('nov').value=s.config.novelty;$('novv').textContent=Math.round(s.config.novelty*100)+'%';$('nsfw').checked=s.config.allowNsfw;$('ex').value=s.config.exclude.join('\\n')}
async function act(b){try{const r=await api('POST',b);say(r.message);await load()}catch(e){say(e.message)}}
$('nov').oninput=()=>$('novv').textContent=Math.round($('nov').value*100)+'%';$('save').onclick=()=>act({prefs:{novelty:+$('nov').value,allowNsfw:$('nsfw').checked,exclude:$('ex').value.split('\\n').map(x=>x.trim()).filter(Boolean)}});load().catch(e=>say(e.message))</script></html>`;

export async function serveUi(port = 0): Promise<{ url: string; server: Server }> {
  const key = randomBytes(24).toString("base64url");
  let own = "";
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const k = Buffer.from(u.searchParams.get("k") ?? "");
    const json = (c: number, o: object): void => { res.writeHead(c, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(o)); };
    if (req.headers.host !== own || k.length !== key.length || !timingSafeEqual(k, Buffer.from(key)) || (req.headers.origin && req.headers.origin !== `http://${own}`)) return json(403, { error: "open the exact address printed by mod-atlas ui" });
    if (req.method === "GET" && u.pathname === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" }).end(PAGE); return; }
    if (u.pathname !== "/api") return json(404, { error: "not found" });
    if (req.method === "GET") {
      const c = loadConfig();
      return json(200, { config: { novelty: c.novelty, allowNsfw: c.allowNsfw, exclude: c.exclude }, providers: Object.values(PROVIDERS).map((p) => { const cr = p.credential; return { id: p.id, label: p.label, coverage: p.coverage, disabled: c.disabledProviders.includes(p.id), state: c.disabledProviders.includes(p.id) ? "off" : usable(p) ? "ready" : "needs a key", credential: cr, source: cr ? credentialSource(cr) : null, credLabel: cr ? CREDENTIALS[cr].label : null, credUrl: cr ? CREDENTIALS[cr].url : null }; }) });
    }
    if (req.method !== "POST" || !/^application\/json/.test(req.headers["content-type"] ?? "")) return json(405, { error: "unsupported request" });
    let body = "";
    req.on("data", (d: Buffer) => { body += d; if (body.length > 100_000) req.destroy(); });
    req.on("end", () => {
      try {
        const b = JSON.parse(body) as { toggle?: string; on?: boolean; credential?: string; value?: string | null; prefs?: { novelty: number; allowNsfw: boolean; exclude: string[] } };
        if (b.toggle && b.toggle in PROVIDERS) { const off = new Set(loadConfig().disabledProviders); if (b.on) off.delete(b.toggle); else off.add(b.toggle); saveConfig({ disabledProviders: [...off] }); return json(200, { message: "Saved." }); }
        if (b.credential && isCredentialId(b.credential)) { if (b.value === null) { removeCredential(b.credential); return json(200, { message: "Key removed." }); } return json(200, { message: `Key saved in ${setCredential(b.credential, b.value ?? "")}. Restart your AI client to use it.` }); }
        if (b.prefs) { saveConfig({ novelty: Math.max(0, Math.min(1, Number(b.prefs.novelty) || 0)), allowNsfw: !!b.prefs.allowNsfw, exclude: b.prefs.exclude.map(String).slice(0, 500) }); return json(200, { message: "Preferences saved." }); }
        json(400, { error: "nothing to change" });
      } catch (e) { json(400, { error: (e as Error).message }); }
    });
  });
  await new Promise<void>((r, j) => { server.once("error", j); server.listen(port, "127.0.0.1", r); });
  own = `127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url: `http://${own}/?k=${key}`, server };
}
