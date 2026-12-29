import { home } from "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { getText, getJson, rawFetch, resetHosts } from "../src/util/http.ts";
import { join } from "node:path";
import { Store, store } from "../src/db.ts";
import { record } from "../src/providers/base.ts";
import { ProviderError } from "../src/types.ts";

const error = (kind: string, status?: number) => (e: unknown) => e instanceof ProviderError && e.kind===kind && (status===undefined || e.status===status);

test("credentialed calls isolate users, omit disk rows, and respect ttl=0", async t=>{
  resetHosts();
  let hits=0;
  t.mock.method(globalThis,"fetch",async(_u: unknown, o: RequestInit)=>{hits++; return Response.json({scope:new Headers(o.headers).get("authorization")?.endsWith("one")?1:2});});
  const url="https://qa.invalid/credential-scope";
  const get=(token:string,ttl=1000)=>getJson<{scope:number}>(url,{headers:{Authorization:"Bearer "+token},ttl,vary:"authenticated"});
  assert.equal((await get("one")).scope,1); assert.equal((await get("two")).scope,2);assert.equal((await get("two")).scope,2);
  assert.equal(hits,2);await get("two",0);assert.equal(hits,3);
  assert.equal(store().q("SELECT count(*) n FROM http_cache WHERE key LIKE '%credential-scope%'").get()?.n,0);
});

test("credentialed redirects stop before a second network request; untrusted HTTP errors are never echoed", async t=>{
  resetHosts();
  let hits=0,present=false;
  const mock=t.mock.method(globalThis,"fetch",async(_u:unknown,o:RequestInit)=>{
    hits++;present=o.redirect==="manual"||o.redirect==="error";
    return new Response("",{status:302,headers:{location:"https://unrelated.invalid/test"}});
  });
  await assert.rejects(getText("https://api.curseforge.com/v1/test-redir",{headers:{"x-api-key":"fixture"},retries:0}),error("bad_response",302));
  assert.equal(present,true);assert.equal(hits,1);
  mock.mock.mockImplementation(async()=>new Response("reflected-example-secret",{status:403}));
  await assert.rejects(getText("https://qa.invalid/denied",{retries:0}),e=>error("auth",403)(e)&&!String(e).includes("reflected-example-secret"));
});

test("missing / invalid / expired auth responses stay explicit and cannot inherit previous private results", async t=>{
  resetHosts();
  t.mock.method(globalThis,"fetch",async(_u:unknown,o:RequestInit)=> {
    const credential = new Headers(o.headers).get("authorization");
    return credential=== "Bearer valid" ? Response.json({ok:true}) : new Response("",{status:credential ==="Bearer invalid" ? 403 : 401});
  });
  const url="https://fixture.invalid/mods";
  await getJson(url,{headers:{authorization:"Bearer valid"}});
  for(const [token,status] of [["",401],["invalid",403],["expired",401]] as const)
    await assert.rejects(getJson(url,{headers:token?{authorization:"Bearer "+token}:{}}),error("auth",status));
});

test("invalid JSON, queued metadata, oversized bodies and no-store are never reusable successes", async t=>{
  resetHosts();let hits=0;
  t.mock.method(globalThis,"fetch",async()=> {
    hits++;
    if(hits===1) return new Response("<html>temporary error</html>");
    if(hits===2) return Response.json({state:"queued"},{status:202});
    if(hits===3) return new Response("z".repeat(100));
    if(hits===4) return Response.json({data:[]},{headers:{"cache-control":"private, no-store"}});
    return Response.json({data:["x"]});
  });
  const u="https://fixture.invalid/recovery";
  await assert.rejects(getJson(u),error("bad_response"));
  await assert.rejects(getJson(u),error("bad_response",202));
  await assert.rejects(getJson(u,{maxBytes:32}),error("bad_response"));
  assert.deepEqual(await getJson(u),{data:[]});
  assert.deepEqual(await getJson(u),{data:["x"]});
  assert.equal(hits,5);
});

test("CF/CFWidget/cache writes do not persist even when a caller asks for a TTL", async t=>{
  resetHosts();let hits=0;
  t.mock.method(globalThis,"fetch",async()=>Response.json({revision:++hits}));
  for(const url of ["https://api.curseforge.com/v1/project/123","https://api.cfwidget.com/123"]){
    const a=await getJson<{revision:number}>(url); const b=await getJson<{revision:number}>(url);assert.notEqual(a.revision,b.revision);
    store().cachePut("GET "+url,null,"old",10000);assert.equal(store().cacheGet("GET "+url),null);
  }
  const db=store();const cf=record({provider:"curseforge",id:"71652",game:"minecraft",name:"Policy",url:"https://www.curseforge.com/"});
  assert.equal(db.putMods([cf]),0);db.putVersions(cf.uid,[]);assert.equal(db.getVersions(cf.uid),null);
  const old=record({provider:"modrinth",id:"legacy",game:"minecraft",name:"LegacyStoredFixture",url:"https://fixture.invalid"});
  assert.equal(db.putMods([old]),1);
  db.q("UPDATE mods SET uid=?,provider=? WHERE uid=?").run(cf.uid,"curseforge",old.uid);
  assert.ok(db.q("SELECT 1 FROM mods WHERE uid=?").get(cf.uid),"legacy row retained for user");
  assert.equal(db.getMod(cf.uid),null);assert.equal(db.count("curseforge"),0);assert.equal(db.bodyAge(cf.uid),null);
  assert.equal(db.searchName("LegacyStoredFixture",{}).length,0);assert.equal(db.searchText(["LegacyStoredFixture"],{}).length,0);assert.equal(db.sameName(old.name,old.game).length,0);
});

test("64-bit FTS last_insert_rowid does not break unrelated prepared updates",()=>{
  const s=new Store(":memory:");
  try {
    s.db.exec("CREATE TABLE probe(x INTEGER PRIMARY KEY); INSERT INTO probe VALUES(9009535716950016)");
    assert.doesNotThrow(()=>s.q("UPDATE probe SET x=x WHERE 0").run());
    assert.equal(s.knownWord("nonexistent"),false);
  }finally{s.close();}
});

test("a cancelled subscriber returns early; the shared response still reaches the other subscriber",async t=>{
  resetHosts();let hits=0;
  let ready!:()=>void, resume!:()=>void;
  const start=new Promise<void>(r=>ready=r), gate=new Promise<void>(r=>resume=r);
  t.mock.method(globalThis,"fetch",async()=>{hits++;ready();await gate;return Response.json({ok:true});});
  const ac=new AbortController(),u="https://fixture.invalid/subscribers";
  const one=getJson(u), two=getJson(u,{signal:ac.signal});await start;
  ac.abort();
  const quick=await Promise.race([two.then(()=>false, error("cancelled")),delay(100,false)]);
  resume();await one;await two.catch(()=>{});assert.equal(quick,true);assert.equal(hits,1);
});

test("a queued caller can cancel while all sockets are busy",async t=>{
  resetHosts();let hits=0;let unlock!:()=>void;const gated=new Promise<void>(r=>unlock=r);
  t.mock.method(globalThis,"fetch",async()=>{hits++;await gated;return Response.json({});});
  const jobs=Array.from({length:4},(_,i)=>rawFetch("https://fixture.invalid/load"+i));while(hits<4)await delay(1);
  const c=new AbortController();const queued=rawFetch("https://fixture.invalid/load5",{signal:c.signal});c.abort();
  const quick=await Promise.race([queued.then(()=>false,error("cancelled")),delay(100,false)]);
  unlock();await Promise.all(jobs);await queued.catch(()=>{});assert.equal(quick,true);assert.equal(hits,4);
});

test("both Retry-After forms pause the whole host immediately",async t=>{
  let hits=0;let ra="60";
  t.mock.method(globalThis,"fetch",async()=>{hits++;return new Response("",{status:429,headers:{"retry-after":ra}});});
  for(const value of ["60",new Date(Date.now()+60_000).toUTCString()]){
    resetHosts();hits=0;ra=value;const u="https://fixture.invalid/limit";
    await assert.rejects(rawFetch(u,{retries:0}),error("rate_limit"));await assert.rejects(rawFetch(u+"b",{retries:0}),error("rate_limit"));assert.equal(hits,1);
  }
});

test("real loopback slow response times out and subsequent request recovers",async()=>{
  resetHosts();
  let slow=true;
  const s=createServer((_q,r)=>{if(slow)setTimeout(()=>r.end("{}"),100);else r.end('{"recovered":true}');});
  await new Promise<void>(r=>s.listen(0,"127.0.0.1",r));
  try{
    const u="http://127.0.0.1:"+(s.address() as AddressInfo).port+"/timeout";
    await assert.rejects(getJson(u,{timeout:25,retries:0}),error("timeout"));
    slow=false;assert.deepEqual(await getJson(u,{timeout:1000,retries:0}),{recovered:true});
  }finally{s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}
});

test("pre-existing CF records are left untouched and excluded from vocabulary and name queries after reopening",()=>{
  const file=join(home,"legacy-provider.db");
  const original=new Store(file);
  for(let i=0;i<4;i++) original.putMods([record({provider:"modrinth",id:String(i),game:"minecraft",name:"Alligator amber "+i,url:"https://fixture.invalid"})]);
  original.q("UPDATE mods SET provider='curseforge'").run();original.close();
  const reopened=new Store(file);
  try{
    assert.equal(reopened.knownWord("alligator"),false);assert.equal(reopened.correct("alligtor"),null);
    assert.equal(reopened.searchName("Alligator amber",{}).length,0);assert.equal(reopened.count(),0);
    assert.equal(reopened.q("SELECT count(*) AS n FROM mods").get()?.n,4);
  }finally{reopened.close();}
});
test("conditional public response revalidation touches an ETag but expiry plus no-store removes a stale body",async t=>{
  resetHosts();let hits=0;let matched=false;
  t.mock.method(globalThis,"fetch",async(_u:unknown,o:RequestInit)=>{
    hits++;
    if(hits===1)return new Response("v1",{headers:{etag:'"one"'}});
    if(hits===2){matched=new Headers(o.headers).get("if-none-match")==='"one"';return new Response(null,{status:304});}
    if(hits===3)return new Response("v2",{headers:{"cache-control":"no-store"}});
    return new Response("",{status:503});
  });
  const url="https://fixture.invalid/etag";
  await getText(url,{ttl:1,retries:0});await delay(5);
  const r=await getText(url,{ttl:1,retries:0});assert.equal(matched,true);assert.equal(r.text,"v1");assert.equal(r.fromCache,true);
  await delay(5);assert.equal((await getText(url,{ttl:1,retries:0})).text,"v2");
  await assert.rejects(getText(url,{ttl:1,retries:0}),error("down",503));
});

test("generic mod.io rows/versions cannot outlive or override the provider's own permission-checked history",()=>{
  const db=store();
  const mod=record({provider:"modio",id:"42/666",game:"bonelab",name:"RetiredNomadFixture",url:"https://mod.io/g/bonelab/m/former"});
  assert.equal(db.putMods([mod]),0); db.putVersions(mod.uid,[]);assert.equal(db.getVersions(mod.uid),null);
  const old=record({provider:"modrinth",id:"old-hidden",game:"bonelab",name:mod.name,url:"https://example.invalid"});
  assert.equal(db.putMods([old]),1);db.q("UPDATE mods SET uid=?,provider=? WHERE uid=?").run(mod.uid,mod.provider,old.uid);
  assert.equal(db.getMod(mod.uid),null);
  assert.equal(db.count("modio"),0);assert.equal(db.searchName(mod.name,{}).length,0);
  assert.equal(db.searchText([mod.name],{providers:["modio"]}).length,0);assert.equal(db.sameName(mod.name,mod.game).length,0);
  assert.equal(db.prune("modio","bonelab",Infinity),0);
  assert.ok(db.q("SELECT 1 FROM mods WHERE uid=?").get(mod.uid),"user legacy record is preserved");
});
