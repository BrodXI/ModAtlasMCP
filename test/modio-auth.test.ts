import { home } from "./setup.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Store, useStore } from "../src/db.ts";
import { record } from "../src/providers/base.ts";
import { getModioAuth, getModioAuthStatus, modioApiOrigin, authScope, saveModioCredential, removeModioCredential,
  validateConfiguredModio, requestModioEmailCode, beginModioOAuth } from "../src/providers/modio-auth.ts";
import { parseModioProjectUrl, rememberPublicModio, keylessModioGet, keylessModioSearch, keylessModioVersions, clearModioPublicHistory, forgetPublicModio, forgetPublicModioGame } from "../src/providers/modio-keyless.ts";
import { resetHosts } from "../src/util/http.ts";
import type { GameDef } from "../src/games.ts";
const realFetch = globalThis.fetch, token = "fixtureOpaqueToken-notReal", key = "f".repeat(32);
const db = new Store(":memory:"); useStore(db);
afterEach(()=>{
  globalThis.fetch=realFetch; resetHosts(); clearModioPublicHistory();
  for(const name of ["MODIO_API_KEY","MODIO_ACCESS_TOKEN","MODIO_API_ORIGIN"]) delete process.env[name];
  if(process.platform === "win32") removeModioCredential(); // isolated DPAPI data dir ONLY
});
function respond(payload: unknown, status=200){return new Response(JSON.stringify(payload), {status, headers:{"content-type":"application/json"}});}
test("missing credential does not reach mod.io; origin allowlist rejects off-domain and ambiguous syntax", async()=>{
  assert.equal(getModioAuth(), null);
  assert.deepEqual(getModioAuthStatus(), {state:"missing",method:null,source:"missing",expiresAt:null});
  let hit=0; globalThis.fetch=async()=>{ hit++; throw Error(); };
  await assert.rejects(()=>validateConfiguredModio(),/No mod.io credential/); assert.equal(hit,0);
  assert.equal(modioApiOrigin("https://u-23.modapi.io/v1"),"https://u-23.modapi.io");
  for(const u of ["http://api.mod.io","https://g-2.modapi.io.evil.test","https://u-1.modapi.io:123","https://api.mod.io@evil.test","https://api.mod.io?q=a","https://127.0.0.1/v1","https://api.mod.io/../v1"]) assert.throws(()=>modioApiOrigin(u));
});
test("explicit token selection, override, sanitized status, opaque per-account cache scope", ()=>{
  process.env.MODIO_ACCESS_TOKEN=key; process.env.MODIO_API_KEY="1".repeat(32);
  assert.deepEqual(getModioAuth(), {kind:"bearer",value:key});
  assert.equal(getModioAuthStatus().source,"environment");
  delete process.env.MODIO_ACCESS_TOKEN;
  assert.equal(getModioAuth()?.kind,"apiKey");
  assert.doesNotMatch(JSON.stringify(getModioAuthStatus()),/1{32}/);
  assert.notEqual(authScope({kind:"apiKey",value:key}),authScope({kind:"bearer",value:key}));
  process.env.MODIO_API_KEY="key:not-a-key"; assert.equal(getModioAuthStatus().state,"invalid"); assert.throws(()=>getModioAuth(),/Malformed/);
  process.env.MODIO_API_KEY=JSON.stringify({kind:"bearer",value:token,expiresAt:1}); assert.equal(getModioAuthStatus().state,"expired"); assert.throws(()=>getModioAuth(),/expired/);
});
test("validation uses an uncached GET; discarded error bodies and no credential in SQLite", async()=>{
  process.env.MODIO_ACCESS_TOKEN=token;
  const statuses=[200,401,403,429,503]; let n=0;
  globalThis.fetch=async(input,opts)=>{
    assert.match(String(input),/^https:\/\/api\.mod\.io\/v1\/games\?_limit=1$/);
    assert.equal(new Headers(opts?.headers).get("authorization"),"Bearer "+token);
    return respond(n===0?{data:[]}:{error:token},statuses[n++]);
  };
  assert.equal((await validateConfiguredModio()).state,"valid");
  for(const HTTP of statuses.slice(1)) await assert.rejects(()=>validateConfiguredModio(),(e:Error&{status?:number})=>e.status===HTTP&&!String(e).includes(token));
  assert.equal(n,5);
  assert.equal(db.q("SELECT count(*) AS n FROM http_cache").get()?.n,0);
});
test("secure-only storage refuses old plaintext on read and preserves it on failed replacement on a keychain-less machine",()=>{
  const dir=join(home,"no-keyring");mkdirSync(join(dir,"credentials"),{recursive:true});
  writeFileSync(join(dir,"credentials","modio.plain"),"legacy-dummy");
  const script=`Object.defineProperty(process,'platform',{value:'linux'});const m=await import('./src/providers/modio-auth.ts');
    if(m.getModioAuth()!==null)throw Error('legacy plaintext was used');
    try {m.saveModioCredential({kind:'bearer',value:'replacement-dummy'});throw Error('saved');} catch(e){if(!String(e).includes('OS credential store'))throw e;}
    const fs=await import('node:fs'); if(fs.readFileSync(process.env.MODATLAS_HOME+'/credentials/modio.plain','utf8')!=='legacy-dummy')throw Error('previous data discarded');`;
  execFileSync(process.execPath,["--input-type=module","-e",script],{env:{...process.env,PATH:dir,MODATLAS_HOME:dir},stdio:"pipe",windowsHide:true});
});
test("native Windows DPAPI writes ciphertext; replaces, validates local expiry, removes", {skip:process.platform!=="win32"}, ()=>{
  assert.match(saveModioCredential({kind:"bearer",value:token,expiresAt:Math.floor(Date.now()/1000)+3600}),/DPAPI/);
  const folder=join(home,"credentials");
  assert(!readFileSync(join(folder,"modio.dpapi"),"utf8").includes(token));
  assert(!existsSync(join(folder,"modio.plain")));
  assert.equal(getModioAuth()?.value,token);
  saveModioCredential({kind:"apiKey",value:key}); assert.equal(getModioAuth()?.value,key);
  assert.throws(()=>saveModioCredential({kind:"bearer",value:token,expiresAt:10}),/expired/);
  assert.equal(getModioAuth()?.value,key); removeModioCredential(); assert.equal(getModioAuth(),null);
  assert.equal(readdirSync(folder).filter(n=>n.startsWith("modio.")).length,0);
});
test("email flow uses same game key, explicit action, one-use handle; no secret in result or error", async()=>{
  const opts={gameId:23,apiKey:key,email:"test+dummy@example.invalid",consent:true as const};
  let n=0; globalThis.fetch=async(i,o)=>{
    const u=new URL(String(i)); assert.equal(u.origin,"https://g-23.modapi.io");
    assert.equal(u.searchParams.get("api_key"),key); assert.equal(o?.method,"POST");
    const body=new URLSearchParams(String(o?.body)); assert.equal(body.get("email"),opts.email);
    n++;
    if(n===1) {assert.equal(u.pathname,"/v1/oauth/emailrequest");return respond({code:200,success:true});}
    assert.equal(u.pathname,"/v1/oauth/emailexchange");assert.equal(body.get("security_code"),"ABC123");
    return respond({error:opts.email+key+token},401);
  };
  await assert.rejects(()=>requestModioEmailCode({...opts,consent:false as true}),/consent/); assert.equal(n,0);
  const handle=await requestModioEmailCode(opts);
  await assert.rejects(()=>handle.exchange("ABC123"),(e:Error)=>/rejected/.test(e.message)&&![key,opts.email,token,"ABC123"].some(s=>e.message.includes(s)));
  await assert.rejects(()=>handle.exchange("ABC123"),/ended/);assert.equal(n,2);
});
test("confidential OAuth binds callback with state and one use; requests only read, stores per session", async()=>{
  let saved="", n=0;
  const f=beginModioOAuth({gameId:23,clientId:"524",clientSecret:"dummy-secret",redirectUri:"https://studio.invalid/callback",persistForSession:(c)=>{saved=c.value;}});
  const url=new URL(f.authorizeUrl);assert.equal(url.origin,"https://mod.io");assert.equal(url.searchParams.get("scope"),"read"); assert(!f.authorizeUrl.includes("dummy-secret"));
  const state=url.searchParams.get("state");
  await assert.rejects(()=>f.finish("https://studio.invalid/callback?code=dummy&state=invalid"),/callback/);
  await assert.rejects(()=>f.finish("https://other.invalid/callback?code=dummy&state="+state),/callback/);
  globalThis.fetch=async(i,o)=>{n++;assert.match(String(i),/g-23\.modapi\.io\/v1\/oauth\/token$/); const body=new URLSearchParams(String(o?.body));assert.equal(body.get("client_secret"),"dummy-secret");return respond({access_token:token,expires_in:"3600",token_type:"bearer"});};
  const cb="https://studio.invalid/callback?code=dummy&state="+state;
  assert.equal((await f.finish(cb)).stored,true);assert.equal(saved,token);assert.equal(n,1);await assert.rejects(()=>f.finish(cb),/callback/);
});
const game={key:"bonelab",ids:{modio:"bonelab"}} as GameDef;
function item(n=1){ return record({provider:"modio",id:"23/"+n,game:"bonelab",name:"Forest Flashlight",url:"https://mod.io/g/bonelab/m/forest-flashlight",tags:["Gear"],summary:"A dim lamp",body:"private input not carried",
  extra:{modioPublic:true,unsafe:token}}); }
test("local public history has correct numeric and URL identities and rejects alternate host; private credentials/payloads never appear", ()=>{
  assert.throws(()=>keylessModioSearch({text:"lamp",limit:1},game),/live catalogue/);
  const x=item();rememberPublicModio([{...x,extra:{modioPublic:false}}]);assert.throws(()=>keylessModioGet(x.id));
  rememberPublicModio([x]);
  const r=keylessModioGet(x.url+"?portal=steam"); assert.equal(r.uid,x.uid); assert.equal(r.extra.discoveryCoverage,"partial");assert.equal(r.body,null);assert(!JSON.stringify(r).includes(token));
  assert.equal(keylessModioGet(x.id).name,x.name);
  const row=db.q("SELECT data FROM modio_public_history_v1").get()!.data as string;assert(!row.includes(token));assert(!row.includes("private input"));
  assert.equal(parseModioProjectUrl("https://evil.invalid/g/bonelab/m/a"),null);
  assert.equal(parseModioProjectUrl("https://someone@mod.io/g/a/m/b"),null);
  assert.equal(keylessModioSearch({text:"Flashligt",tags:["Gear"],limit:1},game)[0]?.id,x.id);
  assert.throws(()=>keylessModioSearch({text:"zzqx",limit:1},game),/live catalogue/);
  assert.throws(()=>keylessModioSearch({text:"lamp",loader:"Quest",limit:1},game),/cannot verify/);
  assert.throws(()=>keylessModioVersions(x.id),/require a live/);
});
test("keyless age bounds, explicit unlisting and slug ambiguity prevent claiming current access",()=>{
  const x=item();rememberPublicModio([x,item(2)]); assert.throws(()=>keylessModioGet(x.url));
  forgetPublicModio("23/2");assert.equal(keylessModioGet(x.url).id,x.id);
  db.q("UPDATE modio_public_history_v1 SET seen=?").run(Date.now()-2*864e5);assert.equal(keylessModioGet(x.url).extra.discoveryCoverage,"stale");
  db.q("UPDATE modio_public_history_v1 SET seen=?").run(Date.now()-8*864e5);assert.throws(()=>keylessModioGet(x.url));
});
test("email exchange success stores only in the DPAPI vault; repeated attempts do not send mail", {skip:process.platform!=="win32"},async()=>{
  const opts={gameId:584,apiKey:key,email:"fixture@example.invalid",consent:true as const};
  let n=0;
  globalThis.fetch=async()=>++n===1?respond({code:200,success:true}):respond({access_token:token,date_expires:Math.floor(Date.now()/1000)+86400});
  const pending=await requestModioEmailCode(opts);
  const result=await pending.exchange("9KX05");
  assert.deepEqual(Object.keys(result).sort(),["expiresAt","stored"]);assert.equal(getModioAuth()?.value,token);
  await assert.rejects(()=>pending.exchange("9KX05"),/ended/);assert.equal(n,2);
});
test("no local search silently drops an unknown filter; explicit URL revocation removes a snapshot",()=>{
  const x=item();rememberPublicModio([x]);
  assert.throws(()=>keylessModioSearch({text:"flashlight",limit:1,...{platform:"android"}},game),/cannot be verified/);
  assert.throws(()=>keylessModioSearch({text:"flashlight",limit:1,...{category:"map"}},game),/cannot be verified/);
  forgetPublicModio(x.url);assert.throws(()=>keylessModioGet(x.id),/live catalogue/);
});

test("an authoritative restriction drops only that game's public history", () => {
  const a=item(), b={...item(8),id:"231/8",game:"other",url:"https://mod.io/g/other/m/forest-flashlight"};
  rememberPublicModio([a,b]); assert.equal(keylessModioGet("modio:23/1").id,"23/1");
  forgetPublicModioGame(23); assert.throws(()=>keylessModioGet(a.id)); assert.equal(keylessModioGet(b.id).id,"231/8");
  forgetPublicModioGame("other"); assert.throws(()=>keylessModioGet(b.id));
});

test("email request accepts the official code:201 Message Object without exposing its email, and rejects explicit failure", async()=>{
  const opts={gameId:23,apiKey:key,email:"fixture@example.invalid",consent:true as const};
  globalThis.fetch=async()=>respond({code:201,message:"Enter the code delivered to "+opts.email});
  const handle=await requestModioEmailCode(opts);
  assert.equal(typeof handle.exchange,"function"); assert(!JSON.stringify(handle).includes(opts.email));
  globalThis.fetch=async()=>respond({code:201,success:false,message:opts.email});
  await assert.rejects(()=>requestModioEmailCode(opts),(e:Error)=>e.message.includes("not confirm")&&!e.message.includes(opts.email));
});
