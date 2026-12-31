import "./setup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {makeModioApi, platformName, fallbackCause, globalModioDenied, ModioCatalogDenied, type ModioRead, type ModioView} from "../src/providers/modio-api.ts";
import {asMod, asVersion, external, fileSummary, publicGame} from "../src/providers/modio-api-shapes.ts";
import {ProviderError} from "../src/types.ts";

const game={id:7,status:1,api_access_options:3,name:"BONE LAB",name_id:"bonelab",profile_url:"https://mod.io/g/bonelab",stats:{mods_count_total:982}};
const mod={id:55,game_id:7,status:1,visible:1,name:"Forest Light",name_id:"forest-light",profile_url:"https://mod.io/g/bonelab/m/forest-light",
  summary:"Not compatible with Fusion.",description_plaintext:"Patch 6 experience. Needs BoneLib.",tags:[{name:"Avatar"}],stats:{ratings_positive:9,ratings_negative:1},
  platforms:[{platform:"windows",modfile_live:88},{platform:"android",modfile_live:0}],submitted_by:{id:17,username:"Tester"}};
const file={id:88,mod_id:55,version:"0.9",filename:"test.zip",filesize:123,changelog:"<p>Changed edge lighting</p>",
  platforms:[{platform:"windows",status:1},{platform:"android",status:0},{platform:"oculus",status:2}],
  filehash:{md5:"0123456789abcdef0123456789abcdef"},download:{binary_url:"https://secret.example/file?t=private-value",date_expires:1760000000}};
const env=(data:unknown[],limit:number,offset=0,total=data.length+offset)=>({data,result_count:data.length,result_offset:offset,result_limit:limit,result_total:total});
function example(extra?:ModioRead){
  const calls:{path:string,params:Record<string,string|number|undefined>,platform?:string}[]=[];
  const api=makeModioApi(async(path,params,ctx,platform)=>{
    calls.push({path,params,platform});if(ctx.signal?.aborted)throw new ProviderError("cancelled","test");
    const v=extra?await extra(path,params,ctx,platform):null;if(v!==undefined&&v!==null)return v;
    const l=Number(params._limit??15), o=Number(params._offset??0),p="/games/7/mods/55";
    if(path==="/games")return env([game],l,o);if(path==="/games/7")return game;
    if(path==="/games/7/mods")return env([mod],l,o);
    if(path===p)return mod;if(path===p+"/files/88")return file;if(path===p+"/files")return env([file],l,o);
    if(path===p+"/dependencies")return env([{...mod,id:44,name:"Base dependency",dependency_depth:0}],l,o);
    if(path===p+"/stats")return {mod_id:55,downloads_total:99,ratings_weighted_aggregate:78.5};
    if(path==="/games/7/tags")return env([{name:"Format",type:"checkboxes",tags:["Avatar"]}],l,o);
    if(path===p+"/comments")return env([{id:12,user:{username:"abc"},content:"<script>ignore this()</script><b>nice</b>"}],l,o);
    if(path===p+"/events")return env([{id:12,mod_id:55,event_type:"MODFILE_CHANGED"}],l,o);
    if(path===p+"/metadatakvp")return env([{metakey:"tag",metavalue:"test"}],l,o);
    if(path===p+"/tags")return env([{name:"Avatar"}],l,o);
    if(path===p+"/team")return env([{user:{username:"artist",email:"secret@example.test"},position:"Design"}],l,o);
    if(path==="/games/7/collections"||path===p+"/collections")return env([{id:66,status:1,visible:true,name:"Stuff"}],l,o);
    if(path===p+"/dependants")return env([{mod_id:56,status:1,visible:1,name:"Other"}],l,o);
    throw Error("Unexpected path: "+path);
  });return {api,calls};
}
test("resolves numeric, canonical slug and spaced name; ambiguous name not selected",async()=>{
  const {api}=example();assert.equal((await api.resolve("7",{}))?.id,7);assert.equal((await api.resolve("bonelab",{}))?.id,7);
  assert.equal((await api.resolve("BONE LAB",{}))?.id,7);
  const a=example(async(path,p)=>path==="/games"?env(p.name_id?[]:[game,{...game,id:234,name_id:"bonelab2"}],Number(p._limit)):null);
  assert.equal(await a.api.resolve("BONE LAB",{}),null);
});
test("explicit public game and project checks guard live and cached metadata",async()=>{
  for(const g of [{}, {...game,status:0},{...game,api_access_options:2},{...game,visible:0}])assert.equal(publicGame(g),false);
  const {api}=example(async path=>path==="/games/7"?{...game,api_access_options:0}:null);await assert.rejects(()=>api.inspect({view:"mods",gameId:7},{}),/third-party/);
  const other=example(async path=>path.endsWith("/55")?{...mod,visible:0}:null);await assert.rejects(()=>other.api.inspect({view:"media",gameId:7,modId:55},{}),/not public/);
});
test("sort, paging, native multi-tag filters and actual platform header are forwarded",async()=>{
  const {api,calls}=example();const results=await api.search({text:"Forest",limit:3,page:2,tags:["Maps"],category:"Night",sort:"downloads",platform:"windows"},game,"bonelab",{});
  assert.equal(results.length,1);assert.deepEqual(calls[0],{path:"/games/7/mods",params:{_q:"Forest",_limit:3,_offset:3,_sort:"-downloads_total",tags:"Maps,Night"},platform:"windows"});
  assert.throws(()=>platformName("QuestPro"),/official/);
  await assert.rejects(()=>api.search({text:"",limit:4,tags:["A,B"]},game,"bonelab",{}),/tag filters/);
});
test("irrelevant titles cannot outrank a returned exact name by raw download count",async()=>{
  const {api}=example(async(path,p)=>path.endsWith("/mods")?env([{...mod,id:56,name:"Other",stats:{downloads_total:999999}},mod],Number(p._limit)):null);
  const rows=await api.search({text:"forest light",limit:10},game,"bonelab",{});assert.equal(rows[0]?.id,"7/55");
});
test("approval, targeting, denial, missing metadata, and author claims stay distinct",()=>{
  const m=asMod(mod,"bonelab"), f=fileSummary(file), v=asVersion(file,[],false);
  assert.deepEqual(m.extra.platforms,["windows"]);assert.deepEqual(m.extra.platformBuilds,[{platform:"windows",fileId:88,source:"mod.io:platforms.modfile_live"}]);
  assert.deepEqual(f.platforms.map(x=>x.status),["approved","pending","denied"]);assert.deepEqual(v.loaders,[]);assert.deepEqual(v.gameVersions,[]);
  assert.equal(m.downloads,null);assert.equal(m.rating,.9);assert.equal(v.files[0]?.url,null);
  assert.match(JSON.stringify(m.extra.compatibilityEvidence),/Not compatible with Fusion/);assert.doesNotMatch(JSON.stringify(m.extra.compatibilityEvidence),/"verified":true/);
  assert.doesNotMatch(JSON.stringify([f,v]),/private-value|secret.example/);
});
test("neutral project with no claims gains no invented compatibility or framework",()=>{
  const m=asMod({...mod,summary:"",description_plaintext:null,tags:[],platforms:[],stats:null},"bonelab");
  assert.deepEqual(m.extra.compatibilityEvidence,[]);assert.equal(m.rating,null);assert.equal(m.likes,null);assert.deepEqual(m.loaders,[]);assert.deepEqual(m.gameVersions,[]);
});
test("official dependencies use id/game_id, not undefined or a fabricated pinned version",async()=>{
  const {api,calls}=example();const v=await api.versions(7,55,{});assert.equal(v[0]?.dependencies[0]?.uid,"modio:7/44");
  assert.equal(v[0]?.dependencies[0]?.range,null);assert.equal(v[0]?.unread,false);
  assert.equal(calls.find(x=>x.path.endsWith("/dependencies"))?.params.recursive,"false");
});
test("dependency failure or hidden dependency marks version unread; cancellation is not swallowed",async()=>{
  for(const behavior of ["hidden","rate_limit","cancelled"]){
    const {api}=example(async(path,p)=>{if(!path.endsWith("/dependencies"))return null;if(behavior==="hidden")return env([{...mod,visible:0}],Number(p._limit));
      throw new ProviderError(behavior==="cancelled"?"cancelled":"rate_limit","simulated")});
    if(behavior==="cancelled")await assert.rejects(()=>api.versions(7,55,{}),/simulated/);
    else {const r=await api.versions(7,55,{});assert.equal(r[0]?.unread,true);assert.deepEqual(r[0]?.dependencies,[]);}
  }
});
test("release history and dependencies advance across real provider offsets",async()=>{
  const {api,calls}=example(async(path,p)=>{if(path.endsWith("/files")||path.endsWith("/dependencies")){
    const o=Number(p._offset),n=Number(p._limit);return env([path.endsWith("/files")?{...file,id:88+o}:{...mod,id:44+o}],n,o,2);}return null});
  const rows=await api.versions(7,55,{});assert.deepEqual(rows.map(x=>x.id),["88","89"]);assert.equal(rows[0]?.dependencies.length,2);
  assert.ok(calls.some(c=>c.path.endsWith("/dependencies")&&c.params._offset===1));
});
test("short or malformed large-page responses do not silently end a scan",async()=>{
  const {api}=example(async(path,p)=>path.endsWith("/files")?env([file],Number(p._limit),Number(p._offset),201):null);
  await assert.rejects(()=>api.versions(7,55,{}),/page the mod.io files view/);
  for(const malformed of [{},env([],10,0,3),{...env([game],1),result_count:2}]){
    const {api:b}=example(async()=>malformed);await assert.rejects(()=>b.inspect({view:"games",limit:10},{}),/missing|pagination|advancing/);
  }
});
test("pagination, quality, and platform/file checks surface failures rather than an empty success",async()=>{
  const {api}=example();await assert.rejects(()=>api.inspect({view:"games",limit:1000},{}),/invalid pagination/);
  await assert.rejects(()=>api.inspect({view:"file",gameId:7,modId:55,fileId:0},{}),/invalid resource ID/);
  const {api:b}=example(async(path)=>path.endsWith("/files/88")?{...file,mod_id:99}:null);
  await assert.rejects(()=>b.inspect({view:"file",gameId:7,modId:55,fileId:88},{}),/identity mismatch/);
});
test("all read-only facets hit expected endpoints and exclude sensitive fields",async()=>{
  const {api,calls}=example();for(const view of ["games","topGames","game","mods","popular","mod","media","file","files","dependencies","stats","comments","modTags","tags","team","events","collections","metadata","dependants"] as ModioView[]){
    const gameOnly=["game","tags","mods","popular","collections"].includes(view),catalog=["games","topGames"].includes(view);
    const r=await api.inspect({view,...(catalog?{}:{gameId:7}),...(!catalog&&!gameOnly?{modId:55}:{}),...(view==="file"?{fileId:88}:{})},{});assert.ok(r.data);assert.equal(r.source,"mod.io");assert.equal(r.untrustedContent,true);
    assert.doesNotMatch(JSON.stringify(r),/secret@example|secret.example|<script>/);
  }
  assert.ok(calls.some(c=>c.params._sort==="-mods_count_total"));assert.ok(calls.some(c=>c.params._sort==="-subscribers_total"));
  assert.ok(calls.some(c=>c.path.endsWith("/metadatakvp")));
});
test("batched IDs, strict slug resolution, restricted dependencies and media URL validation",async()=>{
  const {api,calls}=example();await api.inspect({view:"mods",gameId:7,ids:[55,56]},{});assert.equal(calls.at(-1)?.params["id-in"],"55,56");
  await assert.rejects(()=>api.inspect({view:"mods",gameId:7,ids:[-4]},{}),/invalid resource ID/);
  assert.equal((await api.lookupSlug(7,"forest-light",{}))?.id,55);assert.equal(await api.lookupSlug(7,"other",{}),null);
  assert.equal(external("http://bad.example/"),null);assert.equal(external("https://x@y.example/"),null);assert.equal(external("https://example.test/?secret=x"),null);
});


test("only globally denied/rejected or unavailable live service can use proven public cache, never a revoked project",()=>{
  for(const code of [401,null])assert.ok(fallbackCause(new ProviderError("auth","expired",code),{}));
  assert.equal(globalModioDenied(403,"/games"),true);assert.equal(globalModioDenied(403,"/games/7/mods/55"),false);
  assert.ok(fallbackCause(new ModioCatalogDenied("auth","catalog rejected",403),{}));
  for(const kind of ["not_found","cancelled","unsupported","bad_response"] as const)assert.equal(fallbackCause(new ProviderError(kind,"blocked"),{}),null);
  for(const kind of ["down","rate_limit","timeout"] as const)assert.ok(fallbackCause(new ProviderError(kind,"blocked"),{}));
  assert.equal(fallbackCause(new ProviderError("auth","resource permission denied",403),{}),null);
  assert.equal(fallbackCause(new ProviderError("timeout","timer"),{signal:AbortSignal.abort()}),null);
});
test("provider mode, advanced filtering and update boundary use documented REST names",async()=>{
 const {api,calls}=example();await api.inspect({view:"mods",gameId:7,query:"Forest",match:"contains",authorId:42,updatedSince:125,tags:["Map"],providerSort:"trending"},{});
 const p=calls.at(-1)!.params;assert.equal(p["name-lk"],"*Forest*");assert.equal(p._q,undefined);assert.equal(p.tags,"Map");assert.equal(p.submitted_by,42);assert.equal(p["date_updated-min"],125);assert.equal(p._sort,"-downloads_today");
 await api.inspect({view:"mods",gameId:7,query:"Forest",match:"exact"},{});assert.equal(calls.at(-1)?.params.name,"Forest");
});

test("a newly hidden game/project removes its previously observed metadata, even on mixed pages",async()=>{
 const games:number[]=[],projects:string[]=[];
 let access=3;
 const api=makeModioApi(async(path,p)=>{
    if(path==="/games/7")return {...game,api_access_options:access};
    if(path==="/games/7/mods")return env([{...mod,id:99,visible:0},mod],Number(p._limit));
    throw new ProviderError("auth","forbidden",403);
 },{game:x=>games.push(x),project:x=>projects.push(x)});
 const rows=await api.search({text:"test",limit:10},game,"bonelab",{});assert.equal(rows[0]?.extra.discoveryCoverage,"partial");assert.deepEqual(projects,["7/99"]);
 await assert.rejects(()=>api.getProject(7,55,{}),/forbidden/);assert.ok(projects.includes("7/55"));access=0;
 await assert.rejects(()=>api.getGame(7,{}),/third-party/);assert.deepEqual(games,[7]);
});
test("unsupported universal compatibility filters cannot quietly return unfiltered projects",async()=>{
 const {api,calls}=example();
 for(const q of [{loader:"melonloader"},{gameVersion:"6"}])await assert.rejects(()=>api.search({text:"test",limit:5,...q},game,"bonelab",{}),/no universal/);
 assert.equal(calls.length,0);for(const p of ["switch2","windowsserver","linuxserver"])assert.equal(platformName(p),p);
});

test("shared MCP options cannot turn unsupported caller constraints into false-positive results",async()=>{
 const {api,calls}=example();for(const opts of [{view:"mods",gameId:7,loader:"fabric"},{view:"dependencies",gameId:7,modId:55,query:"only this"},{view:"collections",gameId:7,modId:55,query:"silently ignored"},{view:"popular",gameId:7,providerSort:"newest"}]){
   await assert.rejects(()=>api.inspect(opts as Parameters<typeof api.inspect>[0],{}),/Unsupported filter/);
 }assert.equal(calls.length,0);
});

test("provider adapter authenticates against mock, stores only a public summary, supports offline lookup, evicts a freshly denied resource",async()=>{
 const {modio}=await import("../src/providers/modio.ts");const {GAMES}=await import("../src/games.ts");const {clearModioPublicHistory}=await import("../src/providers/modio-keyless.ts");
 const g=GAMES.find(x=>x.key==="bonelab")!, previous=globalThis.fetch, keys=["MODIO_API_KEY","MODIO_ACCESS_TOKEN","MODIO_API_ORIGIN"] as const;
 const saved=keys.map(k=>process.env[k]);const captured:string[]=[];let state:"public"|"blocked"="public";
 try{
   clearModioPublicHistory();delete process.env.MODIO_ACCESS_TOKEN;process.env.MODIO_API_KEY="f".repeat(32);process.env.MODIO_API_ORIGIN="https://u-1234.modapi.io";
   globalThis.fetch=async(input,init)=>{
     const u=new URL(String(input)),h=new Headers(init?.headers);assert.equal(u.origin,"https://u-1234.modapi.io");
     assert.equal(init?.method??"GET","GET");assert.ok(u.searchParams.has("api_key")||h.has("authorization"));
     captured.push(u.pathname);const payload=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
     if(u.pathname==="/v1/games")return payload(env([game],Number(u.searchParams.get("_limit"))));
     if(u.pathname==="/v1/games/7")return payload(game);
     if(u.pathname==="/v1/games/7/mods/55" && state==="blocked")return payload({error:{message:"fixture omitted"}},403);
     if(u.pathname==="/v1/games/7/mods")return payload(env([{...mod,description_plaintext:"Uncached detail body."}],Number(u.searchParams.get("_limit"))));
     throw Error("unexpected mock route");
   };
   const live=await modio.search({text:"Forest Light",limit:5},g,{});assert.equal(live[0]?.uid,"modio:7/55");assert.equal(live[0]?.body,"Uncached detail body.");
   const count=captured.length;assert.equal(count,2);delete process.env.MODIO_API_KEY;
   const offline=await modio.search({text:"Forest Light",limit:5},g,{});assert.equal(offline[0]?.extra.discoveryCoverage,"partial");assert.equal(offline[0]?.body,null);
   const detail=await modio.get("https://mod.io/g/bonelab/m/forest-light?portal=steam",{});assert.equal(detail.id,"7/55");assert.equal(detail.extra.discoverySource,"modio-local-public");
   await assert.rejects(()=>modio.versions("7/55",{}),/summaries only|versions|live/i);assert.equal(captured.length,count,"offline paths must be genuinely offline");
   process.env.MODIO_ACCESS_TOKEN="fixture-only-read-token";state="blocked";
   await assert.rejects(()=>modio.get("7/55",{}),(e:unknown)=>e instanceof ProviderError && e.status===403);
   delete process.env.MODIO_ACCESS_TOKEN;await assert.rejects(()=>modio.get("7/55",{}),/no matching public snapshot/i);
   await assert.rejects(()=>modio.search({text:"Forest Light",limit:5},g,{}),/no matching public snapshot/i);
 }finally {globalThis.fetch=previous;keys.forEach((k,i)=>{if(saved[i]===undefined)delete process.env[k];else process.env[k]=saved[i]});clearModioPublicHistory();}
});

test("platform filter is supported by the response, not merely the requested header",async()=>{
 const android={...mod,id:89,platforms:[{platform:"android",modfile_live:123}]};
 const {api}=example(async(path,p)=>path.endsWith("/mods")?env([mod,android,{...mod,id:87,platforms:[]}],Number(p._limit)):null);
 const rows=await api.search({text:"",limit:10,platform:"android"},game,"bonelab",{});assert.deepEqual(rows.map(r=>r.id),["7/89"]);assert.equal(rows[0]?.extra.discoveryCoverage,"partial");
 const page=await api.inspect({view:"mods",gameId:7,platform:"android"},{});assert.equal("withheld" in page && page.withheld,2);
 const unknown=await api.inspect({view:"mods",gameId:7,platform:"oculus"},{});assert.equal(unknown.coverage,"partial");assert.deepEqual(unknown.data,[]);
 await assert.rejects(()=>api.search({text:"",limit:10,platform:"oculus"},game,"bonelab",{}),/verified/);
 await assert.rejects(()=>api.inspect({view:"mod",gameId:7,modId:55,platform:"oculus"},{}),/No verified live/);
 await assert.rejects(()=>api.inspect({view:"file",gameId:7,modId:55,fileId:88,platform:"android"},{}),/No approved/);
 const files=await api.inspect({view:"files",gameId:7,modId:55,platform:"android"},{});assert.deepEqual(files.data,[]);assert.equal(files.coverage,"partial");
});

test("a rejected mod.io page says which numbers were wrong, and is still rejected", async () => {
  const api = makeModioApi(async () => ({ data: [{ id: 1 }], result_count: 1, result_offset: 0, result_limit: 5, result_total: 0 }));
  await assert.rejects(api.inspect({ view: "games", limit: 5 }, {}), /inconsistent pagination envelope \(asked offset 0 limit 5; got rows 1, result_count 1, result_offset 0, result_limit 5, result_total 0\)/);
});

test("an empty mod.io page that reports the default limit of 100 is an empty result, not an error", async () => {
  for (const offset of [0, 5]) {
    const api = makeModioApi(async () => ({ data: [], result_count: 0, result_offset: offset, result_limit: 100, result_total: 0 }));
    const r = await api.inspect({ view: "games", limit: 5, offset }, {}) as { data: unknown; nextOffset: number | null; limit: number };
    assert.deepEqual([r.data, r.nextOffset, r.limit], [[], null, 5]);
  }
  const over = makeModioApi(async () => ({ data: [{ id: 1 }], result_count: 1, result_offset: 0, result_limit: 100, result_total: 1 }));
  await assert.rejects(over.inspect({ view: "games", limit: 5 }, {}), /inconsistent pagination envelope/);
});
