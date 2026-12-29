import "./setup.ts";
import test, {afterEach} from "node:test";
import assert from "node:assert/strict";
import { cfSearch, curseforgeRead as read, discoverCurseforgeGame, validateCurseforgeCredential } from "../src/providers/curseforge-api.ts";
import { resetHosts } from "../src/util/http.ts";

const original=globalThis.fetch;
afterEach(()=>{globalThis.fetch=original;resetHosts();delete process.env.CURSEFORGE_API_KEY;});
const mod=(id=17,over:Record<string,unknown>={})=>({id,gameId:432,name:"Ice Bearing",slug:"ice-bearing",links:{websiteUrl:"https://www.curseforge.com/minecraft/mc-mods/ice-bearing"},
  summary:"Ice and winter",authors:[{id:3,name:"Snow",url:"https://www.curseforge.com/members/snow"}],categories:[{id:42,name:"Survival"}],screenshots:[{id:92,url:"https://media.forgecdn.net/shot.png",title:"North",thumbnailUrl:"https://media.forgecdn.net/t.png"}],
  mainFileId:25,isAvailable:true,allowModDistribution:true,latestFilesIndexes:[{gameVersion:"1.21",modLoader:4}],...over});
const file=(id=25,over:Record<string,unknown>={})=>({id,modId:17,fileFingerprint:4294967294,fileName:"example.jar",displayName:"A",releaseType:1,gameVersions:["1.21","Fabric"],hashes:[{algo:1,value:"a".repeat(40)},{algo:2,value:"b".repeat(32)}],downloadUrl:"https://edge.forgecdn.net/files/test.jar",isAvailable:true,dependencies:[1,2,3,4,5,6].map(relationType=>({modId:relationType,relationType})),...over});
const json=(x:unknown,status=200)=>new Response(JSON.stringify(x),{status,headers:{"content-type":"application/json"}});
const setup=(fn:(url:URL,options:RequestInit)=>Response)=>{
  process.env.CURSEFORGE_API_KEY="fictional-test-key";
  globalThis.fetch=async(url,options={})=>{const u=new URL(String(url));assert.equal(u.origin,"https://api.curseforge.com");assert.equal(new Headers(options.headers).get("x-api-key"),process.env.CURSEFORGE_API_KEY);return fn(u,options);};
};
test("Core only reports an uncached verified key for this credential and never echoes provider body",async()=>{
  assert.deepEqual(await validateCurseforgeCredential(),{status:"missing"});
  let n=0;
  setup(()=>++n===1?json({data:[]}):json({message:"bad fictional-test-key"},403));
  assert.deepEqual(await validateCurseforgeCredential(),{status:"valid"});
  process.env.CURSEFORGE_API_KEY="changed-fixture";
  assert.deepEqual(await validateCurseforgeCredential(),{status:"rejected"});
  await assert.rejects(()=>read("games",{}),(e:unknown)=>e instanceof Error && !e.message.includes("fictional-test-key") && /auth/.test(e.message));
});
test("Core traverses the key-visible catalog including later pages, and bounds invalid pages",async()=>{
  const pages:number[]=[];
  setup(u=>{const offset=Number(u.searchParams.get("index"));pages.push(offset);const gs=Array.from({length:offset===0?50:1},(_,n)=>({id:offset+n+1,name:offset?"Other Game":"Example "+n,slug:offset?"other-game":"example-"+n}));return json({data:gs,pagination:{index:offset,resultCount:gs.length,totalCount:51}});});
  assert.deepEqual(await discoverCurseforgeGame("Other Game",{}),{id:"51",name:"Other Game",slug:"other-game"});assert.deepEqual(pages,[0,50]);
  await assert.rejects(()=>read("games",{page:1000,pageSize:50}),/10000/);await assert.rejects(()=>read("games",{pageSize:51}),/1\.\.50/);
});
test("Core resolves dynamic category/class names and sends correct version, loader, author and sort filters",async()=>{
  let sent="";
  setup(u=>{if(u.pathname.endsWith("/categories"))return json({data:u.searchParams.get("classesOnly")==="true"?[{id:4471,name:"Craft",slug:"craft",isClass:true}]:[{id:27,name:"Stone",slug:"stone",classId:20}]});
    sent=u.search;return json({data:[mod(1,{classId:4471}),mod(2,{name:"Other"})],pagination:{index:0,resultCount:2,totalCount:2}});});
  const r=await cfSearch({gameId:432,classId:"Craft",category:"Stone",query:"Ice Bearing",match:"exact",sort:"lastUpdated",sortOrder:"asc",authorId:3,loader:"NeoForge",gameVersion:"1.21",pageSize:4},{});
  const q=new URLSearchParams(sent);
  assert.equal(q.get("classId"),"4471");assert.equal(q.get("categoryId"),"27");assert.equal(q.get("modLoaderType"),"6");assert.equal(q.get("sortField"),"3");assert.equal(q.get("authorId"),"3");assert.equal(q.get("gameVersion"),"1.21");
  // Slugs and display names can both match exactly; this fixture has a duplicate slug.
  assert.equal(r.items.length,2);assert.equal(r.items[0].kind,"modpack");
  await assert.rejects(()=>cfSearch({gameId:432,loader:"Fabric"},{}),/gameVersion/);
  await assert.rejects(()=>cfSearch({gameId:432,gameVersion:"1.21",loader:"nonsense"},{}),/loader/);
});
test("Fuzzy search can broaden empty typo results once; no unrelated candidate counts as exact",async()=>{
  let n=0;setup(()=>json({data:++n===1?[]:[mod(),mod(8,{name:"Caves",slug:"caves"})]}));
  const r=await cfSearch({gameId:432,query:"Ice Bearng",match:"fuzzy"},{});assert.equal(r.broadened,true);assert.equal(n,2);assert.deepEqual(r.items.map(m=>m.id),["17"]);
  const e=await cfSearch({gameId:432,query:"Unrelated",match:"exact"},{});assert.deepEqual(e.items,[]);
});
test("Project includes author IDs, media, distribution status, preserves inaccessible != discontinued",async()=>{
  setup(u=>u.pathname.endsWith("/description")?json({data:"<b>Details</b>"}):json({data:mod(17,{isAvailable:false})}));
  const m=await read("project",{projectId:"17"}) as ReturnType<typeof import("../src/providers/curseforge-api-model.ts").modRecord>;
  assert.equal(m.deprecated,false);assert.equal(m.extra.isAvailable,false); assert.equal(m.extra.mainFileId,25);assert.equal(m.body,"Details");assert.deepEqual((m.extra.authors as {id:number}[]).map(a=>a.id),[3]);assert.equal(m.extra.screenshotCount,1);
});
test("Restricted files keep 6 exact relationship types, two hashes and uint32 fingerprint, without a download URL",async()=>{
  setup(u=>json({data:u.pathname.endsWith("/files/25")?file():mod(17,{allowModDistribution:false})}));
  const v=await read("file",{projectId:17,fileId:25}) as ReturnType<typeof import("../src/providers/curseforge-api-model.ts").fileView>;
  assert.equal(v.download,"restricted");assert.equal(v.version.files[0].url,null);assert.equal(v.fingerprint,4294967294);
  assert.deepEqual(v.version.dependencies.map(x=>x.kind),["embedded","optional","required","optional","incompatible","embedded"]);
  assert.deepEqual(v.version.files[0].hashes,{sha1:"a".repeat(40),md5:"b".repeat(32)});assert.deepEqual(v.version.loaders,["fabric"]);assert.deepEqual(v.version.gameVersions,["1.21"]);
});
test("Absent dependency information stays unknown; malformed and inaccessible file URLs never synthesized",async()=>{
  setup(u=>json({data:u.pathname.endsWith("/files")?[file(25,{dependencies:undefined,downloadUrl:null}),file(26,{isAvailable:false}),file(27,{downloadUrl:"javascript:bad"})]:mod()}));
  const r=await read("files",{projectId:17}) as {items:ReturnType<typeof import("../src/providers/curseforge-api-model.ts").fileView>[]};
  assert.equal(r.items[0].version.unread,true);assert.deepEqual(r.items.map(v=>v.version.files[0].url),[null,null,null]);
});
test("Batch project/file lookups deduplicate, name omissions, and check every parent policy",async()=>{
  const sent:{path:string;body:unknown}[]=[];
  setup((u,o)=>{sent.push({path:u.pathname,body:JSON.parse(String(o.body))});return json({data:u.pathname.endsWith("/files")?[file()]:[mod()]});});
  const mods=await read("projects_batch",{ids:[17,17,99]}) as {missing:number[]}; assert.deepEqual(mods.missing,[99]);assert.deepEqual(sent[0].body,{modIds:[17,99]});
  const files=await read("files_batch",{ids:[25,26]}) as {items:{download:string}[];missing:number[]};assert.deepEqual(files.missing,[26]);assert.equal(files.items[0].download,"available");assert.equal(sent.length,3);assert.deepEqual(sent[2].body,{modIds:[17]});
});
test("Fingerprint endpoint is scoped to game; separate exact/partial evidence; bounded and non-mutating",async()=>{
  setup((u,o)=>{assert.equal(u.pathname,"/v1/fingerprints/432");assert.deepEqual(JSON.parse(String(o.body)),{fingerprints:[4294967294,0,15]});return json({data:{isCacheBuilt:true,exactMatches:[{id:17,file:file()}],partialMatches:[{id:18,file:file(30,{fileFingerprint:444})}],unmatchedFingerprints:[15]}});});
  const r=await read("fingerprints",{gameId:432,fingerprints:[4294967294,0,15,15]}) as {exact:unknown[];partial:unknown[];unmatched:number[]};
  assert.deepEqual(r.exact,[{projectId:17,fileId:25,fingerprint:4294967294}]);assert.deepEqual(r.unmatched,[15]);assert.equal(r.partial.length,1);assert.ok(!JSON.stringify(r).includes("downloadUrl"));
  await assert.rejects(()=>read("fingerprints",{gameId:432,fingerprints:Array(51).fill(1)}),/1\.\.50/);
});
test("Explicit changelog, invalid upstream envelope, invalid numeric path and provider rejection",async()=>{
  setup(u=>u.pathname.includes("/changelog")?json({data:"<div>Changes</div>"}):json({items:[]}));
  assert.equal((await read("changelog",{projectId:17,fileId:25}) as {changelog:string}).changelog,"Changes");
  await assert.rejects(()=>read("files",{projectId:"../secrets"}),/projectId/);
  await assert.rejects(()=>read("games",{}),/bad_response/);
  await assert.rejects(()=>read("upload",{}),/Unknown CurseForge read/);
});


test("Numeric game suffixes survive normalization; top-level class parent 0 is valid",async()=>{
  setup(u=>u.pathname.endsWith("/games")?json({data:[{id:1,slug:"world-1",name:"World 1"},{id:2,slug:"world-2",name:"World 2"}]}):json({data:[{id:6,name:"Mods",isClass:true,parentCategoryId:0,classId:0}]}));
  assert.deepEqual(await discoverCurseforgeGame("World 2",{}),{id:"2",name:"World 2",slug:"world-2"});
  const cats=await read("categories",{gameId:432,classesOnly:true}) as {items:{classId:number|null}[]};assert.equal(cats.items[0].classId,null);
});
test("Explicit per-project denial is not bypassed via a public mirror",async()=>{
  const {curseforge}=await import("../src/providers/curseforge.ts");let calls=0;
  setup(u=>{calls++;return u.pathname==="/v1/games"?json({data:[{id:432}]}):json({},403);});
  await assert.rejects(()=>curseforge.get("17",{}),(e:unknown)=>e instanceof Error && /auth/.test(e.message));
  assert.equal(calls,2);
});
test("Globally invalid key degrades to explicitly annotated public metadata, never forwarding the key",async()=>{
  const {curseforge}=await import("../src/providers/curseforge.ts");process.env.CURSEFORGE_API_KEY="only-for-official-host";
  const hosts:string[]=[];globalThis.fetch=async(url,o={})=>{const u=new URL(String(url));hosts.push(u.hostname);if(u.hostname==="api.curseforge.com")return json({},403);
    assert.equal(u.hostname,"api.cfwidget.com");assert.equal(new Headers(o.headers).has("x-api-key"),false);
    return json({id:17,title:"Ice Bearing",game:"minecraft",urls:{curseforge:"https://www.curseforge.com/minecraft/mc-mods/ice-bearing"},files:[],categories:[],members:[]});};
  const m=await curseforge.get("17",{});assert.equal(m.id,"17");assert.match(String(m.extra.discoveryNote),/Core auth/);
  assert.deepEqual(hosts,["api.curseforge.com","api.curseforge.com","api.cfwidget.com"]);
});
test("Batch parent omissions do not assert an author restriction or expose an unverified download URL",async()=>{
  setup(u=>json({data:u.pathname.endsWith("/files")?[file()]:[]}));
  const out=await read("files_batch",{ids:[25]}) as {items:ReturnType<typeof import("../src/providers/curseforge-api-model.ts").fileView>[]};
  assert.equal(out.items[0].download,"unknown");assert.equal(out.items[0].version.files[0].url,null);
});

test("Per-game v2 versions, version types and featured discovery project only bounded provider-supplied data",async()=>{
  setup((u,o)=>{
    if(u.pathname==="/v2/games/432/versions")return json({data:[{type:4,versions:[{id:17,name:"Custom Version",slug:"custom"}]}]});
    if(u.pathname.endsWith("version-types"))return json({data:[{id:4,name:"Release",slug:"release",status:1}]});
    assert.equal(u.pathname,"/v1/mods/featured");assert.equal(o.method,"POST");return json({data:{featured:[mod(),mod(18)],popular:[],recentlyUpdated:[]}});
  });
  assert.deepEqual((await read("game_versions",{gameId:432,gameVersionTypeId:4}) as {items:unknown[]}).items,[{type:4,id:17,name:"Custom Version",slug:"custom"}]);
  assert.deepEqual((await read("version_types",{gameId:432}) as {items:unknown[]}).items,[{id:4,name:"Release",slug:"release",status:1}]);
  const r=await read("featured",{gameId:432,pageSize:1}) as {featured:{total:number;items:unknown[]}};assert.equal(r.featured.total,2);assert.equal(r.featured.items.length,1);
});

test("Wrong-game search payload and wrong-site project URL never contaminate verified game identity",async()=>{
  setup(()=>json({data:[mod(17,{gameId:2})]}));await assert.rejects(()=>cfSearch({gameId:432,query:"ice"},{}),/unrelated game/);
  setup(()=>json({data:mod(17,{links:{websiteUrl:"https://unrelated.example/pretend"}})}));await assert.rejects(()=>read("project",{projectId:17}),/unrelated project website/);
});
test("Official project URL lookup uses authorized catalog and slug, independently of CFWidget",async()=>{
  const {curseforge}=await import("../src/providers/curseforge.ts");
  const paths:string[]=[];setup(u=>{paths.push(u.pathname);if(u.pathname.endsWith("categories"))return json({data:[{id:6,name:"Mods",slug:"mc-mods",isClass:true}]});
    if(u.pathname.endsWith("search")){assert.equal(u.searchParams.get("slug"),"ice-bearing");return json({data:[mod()]});}
    return json({data:u.pathname.endsWith("/description")?"description":mod()});});
  const m=await curseforge.get("https://www.curseforge.com/minecraft/mc-mods/ice-bearing",{});assert.equal(m.id,"17");assert.deepEqual(paths,["/v1/categories","/v1/mods/search","/v1/mods/17","/v1/mods/17/description"]);
});
test("Generic version history follows additional pages with one policy read and discloses its 200-release cap",async()=>{
  const {curseforge}=await import("../src/providers/curseforge.ts");const pages:number[]=[];let policies=0;
  setup(u=>{if(!u.pathname.endsWith("/files")){policies++;return json({data:mod()});}const index=Number(u.searchParams.get("index"));pages.push(index);
    return json({data:Array.from({length:50},(_,i)=>file(index+i+1)),pagination:{index,resultCount:50,totalCount:208}});});
  const v=await curseforge.versions("17",{});assert.equal(policies,1);assert.deepEqual(pages,[0,50,100,150]);assert.equal(v.length,200);
  assert.equal((v[199] as {historyNextPage?:number}).historyNextPage,5);
});

test("Latest file compatibility pairs do not claim a combination absent from every indexed release",async()=>{
  setup(()=>json({data:[mod(17,{latestFilesIndexes:[{gameVersion:"1.21.1",modLoader:1},{gameVersion:"1.20.1",modLoader:4}]})]}));
  const r=await cfSearch({gameId:432,query:"ice"},{});assert.deepEqual(r.items[0].extra.compatibilityPairs,[{gameVersion:"1.21.1",loader:"forge"},{gameVersion:"1.20.1",loader:"fabric"}]);
});

test("Official inspect actions reject ignored or conflicting filters instead of reporting unconstrained matches",async()=>{
  let calls=0;setup(()=>{calls++;return json({data:[]});});
  await assert.rejects(()=>read("search",{gameId:432,platform:"Quest"}),/Unsupported filter/);
  await assert.rejects(()=>read("games",{query:"something"}),/Unsupported filter/);
  await assert.rejects(()=>read("search",{game:"Other",gameId:432}),/either gameId or game/);
  assert.equal(calls,0);
});
