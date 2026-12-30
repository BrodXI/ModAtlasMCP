/** The setup page: one self-contained document, no external files. Styles first, then markup, then script. */
const STYLE = `
:root{color-scheme:dark;--bg:#0d0d0e;--side:#111113;--card:#151517;--raise:#1c1c1f;--line:#26262a;--edge:#38383e;--text:#ececee;--dim:#9a9aa3;--ok:#7fd3a0;--warn:#e2b869;--bad:#ef8a8a}
*{box-sizing:border-box;margin:0;padding:0}
body{font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;display:grid;grid-template-columns:232px 1fr;-webkit-font-smoothing:antialiased}
nav{background:var(--side);border-right:1px solid var(--line);padding:28px 16px;display:flex;flex-direction:column;gap:4px;position:sticky;top:0;height:100vh}
.brand{display:flex;align-items:center;gap:10px;font-weight:650;font-size:16px;padding:0 10px 24px}
.tab{display:flex;align-items:center;gap:12px;width:100%;border:0;background:none;color:var(--dim);text-align:left;padding:10px;border-radius:9px;font-weight:500}
.tab i{font-style:normal;width:22px;height:22px;border-radius:50%;border:1px solid var(--edge);display:grid;place-items:center;font-size:12px;flex:none}
.tab[aria-current]{background:var(--raise);color:var(--text)}
.tab[aria-current] i{background:var(--text);border-color:var(--text);color:var(--bg)}
.ver{margin-top:auto;padding:0 10px;font-size:12px;color:var(--dim)}
main{width:100%;max-width:720px;margin:0 auto;padding:48px 32px 120px}
h1{font-size:26px;font-weight:650;letter-spacing:-.02em}
.lead{color:var(--dim);margin:6px 0 28px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;margin-bottom:12px;overflow:hidden}
.row{display:flex;align-items:center;gap:14px;padding:16px 18px}
.row+.row,.card>.more{border-top:1px solid var(--line)}
.grow{flex:1;min-width:0}
.name{font-weight:600}
.sub{color:var(--dim);font-size:13px}
.pill{font-size:12px;border:1px solid var(--edge);border-radius:99px;padding:2px 10px;color:var(--dim);white-space:nowrap}
.pill.ok{color:var(--ok);border-color:#2c4a39}
.pill.warn{color:var(--warn);border-color:#4a3f27}
.pill.bad{color:var(--bad)}
button,input,textarea{font:inherit;color:inherit}
button,.btn{cursor:pointer;border:1px solid var(--edge);background:var(--raise);border-radius:9px;padding:8px 16px;font-weight:550;white-space:nowrap}
button:hover,.btn:hover{border-color:#55555d}
button.main{background:var(--text);border-color:var(--text);color:var(--bg)}
button.quiet{background:none;border-color:transparent;color:var(--dim)}
button:disabled{opacity:.5;cursor:default}
a{color:var(--text);text-underline-offset:3px}
:focus-visible{outline:2px solid var(--text);outline-offset:2px}
.sw{appearance:none;width:38px;height:22px;border-radius:99px;background:var(--line);border:1px solid var(--edge);position:relative;cursor:pointer;flex:none}
.sw::after{content:"";position:absolute;width:16px;height:16px;border-radius:50%;background:var(--dim);top:2px;left:2px;transition:left .15s}
.sw:checked{background:var(--text);border-color:var(--text)}
.sw:checked::after{left:18px;background:var(--bg)}
details>summary{cursor:pointer;color:var(--dim);font-size:13px;list-style:none;padding:10px 18px;border-top:1px solid var(--line)}
details>summary::before{content:"+ "}
details[open]>summary::before{content:"- "}
.more{padding:14px 18px;display:grid;gap:10px}
.more ol{padding-left:20px;display:grid;gap:6px;font-size:14px}
.more form{display:flex;gap:8px;flex-wrap:wrap}
input[type=password],textarea{background:var(--bg);border:1px solid var(--edge);border-radius:9px;padding:9px 12px;flex:1;min-width:200px;width:100%}
textarea{min-height:96px;resize:vertical}
input[type=range]{width:100%;accent-color:var(--text)}
.foot{display:flex;justify-content:space-between;gap:12px;margin-top:28px}
.foot .main{margin-left:auto}
#msg{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--raise);border:1px solid var(--edge);border-radius:10px;padding:10px 16px;max-width:min(560px,92vw);box-shadow:0 8px 30px #000a;z-index:2}
#msg:empty{display:none}
#msg.bad{border-color:#5a2e2e;color:var(--bad)}
code{display:block;background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:10px 12px;font:13px/1.5 ui-monospace,Consolas,monospace}
[hidden]{display:none!important}
@media(max-width:700px){
body{display:block}
nav{position:sticky;height:auto;flex-direction:row;flex-wrap:wrap;gap:4px;padding:12px;border-right:0;border-bottom:1px solid var(--line);z-index:1}
.brand{width:100%;padding:0 4px 8px}
.tab{flex:1;width:auto;flex-direction:column;gap:4px;font-size:12px;padding:8px 2px;text-align:center}
.ver{display:none}
main{padding:28px 16px 110px}
.row{flex-wrap:wrap}
}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
`;

const BODY = `
<nav aria-label="Setup steps">
<div class="brand"><svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="13" cy="13" r="11"/><path d="M2 13h22M13 2c-7 6-7 16 0 22M13 2c7 6 7 16 0 22"/></svg>Mod Atlas</div>
<button class="tab" data-s="0"><i>1</i>AI apps</button><button class="tab" data-s="1"><i>2</i>Mod sites</button><button class="tab" data-s="2"><i>3</i>Preferences</button><button class="tab" data-s="3"><i>4</i>Finish</button>
<div class="ver" id="ver"></div>
</nav>
<main>
<section><h1>Connect your AI app</h1><p class="lead">Mod Atlas works inside the AI app you already use. Connect the ones you want.</p><div id="apps"></div></section>
<section hidden><h1>Choose mod sites</h1><p class="lead">Most work right away. A key unlocks more on some sites. Keys stay on this computer.</p><div id="prov"></div></section>
<section hidden><h1>Set your taste</h1><p class="lead">How Mod Atlas picks what to suggest.</p>
<div class="card">
<div class="more"><div style="display:flex;justify-content:space-between"><label class="name" for="nov">Favor little-known mods</label><output id="novv" for="nov"></output></div><input id="nov" type="range" min="0" max="1" step="0.05"></div>
<div class="row"><label class="grow name" for="nsfw">Include adult-tagged mods</label><input id="nsfw" class="sw" type="checkbox"></div>
<div class="more"><label class="name" for="ex">Never recommend</label><div class="sub">One mod id or word per line.</div><textarea id="ex"></textarea></div>
</div></section>
<section hidden><h1>You're ready</h1><p class="lead">Restart your AI app, then ask it for mods. For example:</p><code>Find me a snowy survival mod for Minecraft 1.21.1 Fabric.</code><div class="card" style="margin-top:20px"><div id="sum"></div></div></section>
<div class="foot"><button id="back" class="quiet">Back</button><button id="next" class="main">Continue</button></div>
</main>
<div id="msg" role="status"></div>
`;

const SCRIPT = `
const $=i=>document.getElementById(i);
const el=(t,p={},...c)=>{const e=Object.assign(document.createElement(t),p);e.append(...c.filter(Boolean));return e};
const NOTES={thunderstore:'Lethal Company, Valheim, R.E.P.O., BONELAB',modrinth:'Minecraft',curseforge:'Without a key, only lookups of known projects',modio:'BONELAB and more. Needs a key for the full catalog',nexus:'Skyrim, Fallout and most PC games',steam:'Workshop. A key makes search faster and steadier',github:'A token raises the rate limit',gitlab:'A token raises the rate limit',gamebanana:'Source games, fighting games and more',modworkshop:'PAYDAY and heist games',moddb:'Partial: front listing pages only',gta5mods:'GTA V. Partial: popular and recent mods'};
const STEPS={
curseforge:['Look for "API keys". If a key is already shown, copy it.','If CurseForge asks you to apply first, fill in its form and accept the API terms. They review each request and email the key, so this can take a while.'],
modio:['On the access page, find the API key section and accept the API terms if asked.','Create a key (you can name it Mod Atlas), then copy the API key. Read access is enough.'],
steam:['Steam only gives keys to accounts that have spent at least 5 US dollars in the store.','Under "Domain Name" type localhost, tick the box to agree to the terms, and press Register.','If Steam asks, confirm in the Steam app on your phone. Then copy the line that starts with "Key:".'],
nexus:['On the API Access page, scroll down to "Personal API Key".','If no key is shown, press the button to request one. Then copy it.'],
github:['Give the token a name such as Mod Atlas and pick an expiry date.','Under "Repository access" leave the public, read-only choice selected. Add no permissions.','Press "Generate token" and copy it now. GitHub shows it only once.'],
gitlab:['Press "Generate token" (choose "Legacy token" if asked). Name it Mod Atlas and pick an expiry date.','Tick only "read_api", then create the token.','Copy it now. GitLab shows it only once.']};
let S,step=0,timer;const opened=new Set(),inApp=new URLSearchParams(location.search).has('app');
function say(t,bad){const m=$('msg');m.textContent=t;m.className=bad?'bad':'';clearTimeout(timer);if(t)timer=setTimeout(()=>m.textContent='',bad?9000:5000)}
const api=async(m,b)=>{const r=await fetch('api'+location.search,{method:m,headers:{'content-type':'application/json'},body:b&&JSON.stringify(b)});const j=await r.json();if(!r.ok)throw Error(j.error);return j};
async function act(b,btn){if(btn)btn.disabled=true;try{say((await api('POST',b)).message);await load();return true}catch(e){say(e.message,true);await load().catch(()=>{});return false}finally{if(btn)btn.disabled=false}}
function apps(){const c=S.clients||[];if(!c.length)return[el('div',{className:'card'},el('div',{className:'row'},el('div',{className:'grow'},el('div',{className:'name',textContent:'No supported AI app found'}),el('div',{className:'sub',textContent:'Install Claude, Cursor, VS Code or Windsurf, then reload this page. Manual steps are in docs/INSTALL.md.'}))))];
return[el('div',{className:'card'},...c.map(a=>{const b=el('button',{textContent:a.connected?'Disconnect':'Connect',className:a.connected?'quiet':'main'});b.onclick=()=>act({client:a.name,connect:!a.connected},b);return el('div',{className:'row'},el('div',{className:'grow name',textContent:a.name}),el('span',{className:a.connected?'pill ok':'pill',textContent:a.connected?'Connected':'Not connected'}),b)}))]}
function site(p){const box=el('input',{type:'checkbox',className:'sw',checked:!p.disabled,ariaLabel:'Use '+p.label});box.onchange=()=>act({toggle:p.id,on:box.checked});
const has=p.source&&p.source!=='missing';const label=p.disabled?'Off':has?(p.check==='works'?'Key works':p.check==='rejected'?'Key rejected':'Key not checked'):!p.ready?'Needs a key':p.id==='curseforge'||p.id==='modio'?'Limited':'Ready';
const card=el('div',{className:'card'},el('div',{className:'row'},el('div',{className:'grow'},el('div',{className:'name',textContent:p.label}),el('div',{className:'sub',textContent:NOTES[p.id]||''})),el('span',{className:p.disabled?'pill':label==='Key rejected'?'pill bad':label==='Needs a key'||label==='Limited'||label==='Key not checked'?'pill warn':'pill ok',textContent:label}),box));
if(!p.credential)return card;
const i=el('input',{type:'password',autocomplete:'off',placeholder:p.credLabel,ariaLabel:p.credLabel});const f=el('form',{},i,el('button',{textContent:'Save key',className:'main'}));
f.onsubmit=async e=>{e.preventDefault();if(!i.value.trim())return say('Paste a key first.',true);await act({credential:p.credential,value:i.value},f.querySelector('button'))};
if(has){const t=el('button',{type:'button',textContent:'Check key'});t.onclick=()=>act({check:p.id},t);f.append(t)}
if(p.source==='stored'){const r=el('button',{type:'button',textContent:'Remove',className:'quiet'});r.onclick=()=>act({credential:p.credential,value:null},r);f.append(r)}
const d=el('details',{open:opened.has(p.id)},el('summary',{textContent:has?'Manage key':'Add a key'}),el('div',{className:'more'},f,el('div',{className:'sub'},p.source==='environment'?'A key is set by an environment variable, which wins over a saved one. ':'',keyLink(p,'Get a key from '+p.label))));
d.ontoggle=()=>d.open?opened.add(p.id):opened.delete(p.id);card.append(d,help(p));return card}
// In the app window, key pages open in the default browser instead.
function keyLink(p,text){const a=el('a',{href:p.credUrl,target:'_blank',rel:'noreferrer',textContent:text});if(inApp)a.onclick=e=>{e.preventDefault();api('POST',{openKey:p.credential}).then(j=>say(j.message),x=>say(x.message,true))};return a}
function help(p){const id=p.id+':help';const d=el('details',{open:opened.has(id)},el('summary',{textContent:'New to this? Step by step'}),el('div',{className:'more'},el('ol',{},el('li',{},keyLink(p,'Open the '+p.label+' key page'),' and sign in, or create a free account.'),...(STEPS[p.id]||[]).map(t=>el('li',{textContent:t})),el('li',{textContent:'Come back here, open "'+(p.source&&p.source!=='missing'?'Manage key':'Add a key')+'", paste it and press Save key. Mod Atlas checks it straight away.'})),el('div',{className:'sub',textContent:'A key is like a password. Paste it only here, never into a chat.'})));
d.ontoggle=()=>d.open?opened.add(id):opened.delete(id);return d}
function summary(){const c=(S.clients||[]).filter(a=>a.connected).map(a=>a.name),on=S.providers.filter(p=>!p.disabled&&(p.ready||(p.source&&p.source!=='missing')));
const row=(k,v)=>el('div',{className:'row'},el('div',{className:'grow name',textContent:k}),el('div',{className:'sub',textContent:v}));
return[row('AI apps',c.join(', ')||'None connected yet'),row('Mod sites',on.length+' of '+S.providers.length+' on')]}
function prefs(){$('nov').value=S.config.novelty;$('novv').textContent=Math.round(S.config.novelty*100)+'%';$('nsfw').checked=S.config.allowNsfw;$('ex').value=S.config.exclude.join('\\n')}
let dirty=false;
async function load(){S=await api('GET');$('ver').textContent='Version '+S.version;$('apps').replaceChildren(...apps());$('prov').replaceChildren(...S.providers.map(site));$('sum').replaceChildren(...summary());if(!dirty)prefs()}
async function save(){if(!dirty)return true;dirty=false;const ok=await act({prefs:{novelty:+$('nov').value,allowNsfw:$('nsfw').checked,exclude:$('ex').value.split('\\n').map(x=>x.trim()).filter(Boolean)}});if(!ok)dirty=true;return ok}
async function go(n){if(step===2&&n!==2&&!await save())return;step=n;document.querySelectorAll('section').forEach((s,i)=>s.hidden=i!==n);document.querySelectorAll('.tab').forEach((t,i)=>i===n?t.setAttribute('aria-current','step'):t.removeAttribute('aria-current'));$('back').hidden=n===0;$('next').textContent=n===3?'Finish':n===2?'Save and continue':'Continue';scrollTo(0,0)}
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>go(+t.dataset.s));
$('back').onclick=()=>go(step-1);
$('next').onclick=async()=>{if(step<3)return go(step+1);try{await api('POST',{finish:true});if(inApp)window.close();document.body.replaceChildren(el('main',{},el('h1',{textContent:'All set'}),el('p',{className:'lead',textContent:'You can close this tab. Open Mod Atlas from your desktop or Start menu, or run mod-atlas ui, to change anything.'})));document.body.style.display='block'}catch(e){say(e.message,true)}};
['nov','nsfw','ex'].forEach(i=>$(i).addEventListener('input',()=>{dirty=true;if(i==='nov')$('novv').textContent=Math.round($('nov').value*100)+'%'}));
// Keys saved earlier are verified once each time the page opens.
async function verify(){for(const p of S.providers)if(p.credential&&!p.disabled&&p.source&&p.source!=='missing'&&!p.check){await api('POST',{check:p.credential}).catch(()=>{});await load()}}
go(0);load().then(verify).catch(e=>say(e.message,true));
// The packaged app stops itself when this stops arriving.
if(inApp)setInterval(()=>fetch('ping'+location.search).catch(()=>{}),20000);
`;

export const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mod Atlas setup</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23151517'/%3E%3Cpath d='M24 8 19 19 13 13Z' fill='%23ececee'/%3E%3Cpath d='M8 24 13 13 19 19Z' fill='%237a7a84'/%3E%3C/svg%3E"><style>${STYLE}</style></head><body>${BODY}<script>${SCRIPT}</script></body></html>`;
