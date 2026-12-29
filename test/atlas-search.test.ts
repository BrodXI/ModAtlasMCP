import "./setup.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { findGame } from "../src/games.ts";
import { store } from "../src/db.ts";
import { PROVIDERS } from "../src/providers/index.ts";
import { record } from "../src/providers/base.ts";
import { ProviderError, type ModRecord, type VersionRecord, type Dependency, type ProviderQuery } from "../src/types.ts";
import { dedupe, searchMods, scopedFilters } from "../src/discovery/search.ts";
import { fusionEvidence, identityEvidence } from "../src/discovery/evidence.ts";
import { declares } from "../src/discovery/rank.ts";
import { solve } from "../src/pack/solver.ts";
import { buildPack } from "../src/pack/build.ts";

const mod = (name:string, summary:string, extra:Partial<ModRecord>={}) => record({ provider:"modio", id:name, name, summary, game:"bonelab", url:"https://example.invalid/mod", ...extra });
const release = (id:string, version:string, dependencies:Dependency[]=[], unread=false): VersionRecord => ({ id,version,dependencies,unread,publishedAt:null,channel:"release",gameVersions:[],loaders:[],files:[],downloads:null,changelog:null });
const dep = (uid:string|null, kind:Dependency["kind"]="required", range:string|null=null, versionId?:string): Dependency => ({ uid, name:uid ?? "external-engine", kind, range, ...(versionId ? {versionId} : {}) });
const graph = (map:Record<string,VersionRecord[]>, roots:string[], fixed=true) => solve(roots.map((uid)=>({uid,fixed})),{candidates:async(uid)=>map[uid]??[]});

test("identical titles/copied blurbs, lookalike authors and ports remain distinct",()=>{
  const a=mod("Cool Mod","A convenient new mod for everyone.",{author:"Pilot",sourceUrl:"https://github.com/one/cool"});
  const make=(overrides:Partial<ModRecord>)=>mod("Cool Mod",a.summary,{provider:"curseforge",id:"other",...overrides});
  for(const b of [make({author:"Pilots",sourceUrl:a.sourceUrl}),make({author:"Pilot",sourceUrl:"https://github.com/one/unrelated"}),make({author:null}),make({author:"Pilot",sourceUrl:a.sourceUrl,game:"else"}),make({name:"Cool Mod (Fabric)",author:"Pilot",sourceUrl:a.sourceUrl})]){
    assert.equal(dedupe([a,b]).length,2); assert.equal(b.extra.reuploadOf,undefined);
  }
  const exact=make({author:"PILOT",sourceUrl:"https://github.com/ONE/COOL.git"});
  assert.equal(dedupe([a,exact])[0]?.alsoOn.length,1);
  assert.ok(identityEvidence(a,exact)?.strong);
  const ambiguous=mod("Cool Mod",a.summary,{id:"dupe-native-id",author:a.author,sourceUrl:a.sourceUrl});
  assert.equal(dedupe([a,exact,ambiguous]).length,3);
  assert.equal(dedupe([a,a]).length,1);
});
test("Fusion claims never turn a keyword or negative into verified runtime compatibility",()=>{
  for(const [text,state] of [["Supports BONELAB Fusion.","declared"],["Fusion multiplayer weapon.","inferred"],["Supports multiplayer.","unknown"],["Not Fusion compatible.","contradicted"],["Might work with Fusion.","unknown"],["Fusion support planned.","unknown"]]){
    assert.equal(fusionEvidence(mod("A", text!)).state,state,text);
  }
});
test("release pin, self constraint and already selected optional edges are enforced",async()=>{
  const opts=[release("new","2.0"),release("old","1.0")];
  assert.equal((await graph({A:[release("a","1",[dep("B","required",null,"old")])],B:opts},["A"])).chosen.get("B")?.id,"old");
  await assert.rejects(graph({A:[release("a","1",[dep("A","required",">=2")])]},["A"]),/cannot be satisfied/);
  await assert.rejects(graph({A:[release("a","1",[dep("B","optional",">=3")])],B:opts},["B","A"]),/cannot be satisfied/);
  assert.equal((await graph({A:[release("a","1",[dep("B","optional",">=3")])]},["A"])).chosen.size,1);
  assert.equal((await graph({A:[release("a","1",[dep("B","incompatible",null,"old")])],B:opts},["A","B"])).chosen.get("B")?.id,"new");
});
test("working cycles, broken constraints, unread relationships and external deps are surfaced separately",async()=>{
  const g=await graph({A:[release("a","1",[dep("B","required","compatible"),dep(null)])],B:[release("b","1",[dep("A")],true)]},["A"]);
  assert.equal(g.chosen.size,2);
  assert.ok(g.diagnostics.some(d=>d.kind==="cycle" && d.detail==="A -> B -> A"));
  assert.equal(g.diagnostics.filter(d=>d.kind==="unknown").length,2);
  assert.equal(g.external.length,1);
  await assert.rejects(graph({A:[release("a","1",[dep("B","required",">3")])],B:[release("b","2")]},["A"]),/cannot be satisfied/);
  await assert.rejects(solve([{uid:"A"}],{maxProjects:1,candidates:async(uid)=>[release("v","1",[dep(uid+"1")])]}),/project limit/);
});
test("bounded provider filters have no effect on unrelated providers",()=>{
  const f={tags:["level"],category:"123",classId:"6",platform:"windows",providerSort:"name"};
  assert.deepEqual(scopedFilters("modrinth",f),{});
  assert.equal(scopedFilters("modio",f).classId,undefined);
  assert.equal(scopedFilters("curseforge",f).platform,undefined);
  assert.deepEqual(scopedFilters("modio",f).tags,["level"]);
  assert.equal(declares(["1"],"1.21.1"),false);
  assert.equal(declares(["Build 42"],"b42"),true);
});
type QueryWithPlatform = ProviderQuery & {platform?:string};
test("six user intents: deterministic fixture with real search/ranking pipeline and no network",async()=>{
  const before=PROVIDERS.modio;
  const today = new Date().toISOString();
  const available = [
    mod("Scout Light","An overlooked handheld flashlight; supports Fusion multiplayer.",{downloads:13}),
    mod("Fusion Framework","Popular multiplayer networking.",{downloads:80e6,tags:["multiplayer"]}),
    mod("Dark Grove","A pitch-black woodland forest map without ambient light.",{kind:"map"}),
    mod("Sunny Village","A sunny forest map.",{kind:"map",downloads:90e6}),
    mod("Recoil Control","Realistic weapon handling and reloading.",{downloads:31}),
    mod("Body Climate","Survival body temperature and hypothermia.",{game:"minecraft",loaders:["fabric"],gameVersions:["1.21.1"]}),
    mod("Biome Noise","Temperature controls biome placement.",{game:"minecraft",downloads:3e7}),
    mod("Lost Hamlet","Rebuild abandoned village ruins and find villagers.",{game:"minecraft",downloads:72}),
    mod("Vanilla Houses","Village decorations.",{game:"minecraft",downloads:9e7}),
    mod("Climate Redux","Maintained survival body temperature and hypothermia.",{game:"minecraft",updatedAt:today}),
    mod("Old Climate","A discontinued temperature mod.",{game:"minecraft",deprecated:true}),
  ];
  let calls:QueryWithPlatform[]=[];
  PROVIDERS.modio={...before,auth:"none",search:async(q,g)=>{calls.push(q); return available.filter(m=>m.game===g.key)}};
  try{
    const bench = [
      ["bonelab","A BONELAB flashlight compatible with Fusion multiplayer","Scout Light"],
      ["bonelab","A genuinely pitch-black BONELAB forest map","Dark Grove"],
      ["bonelab","Realistic BONELAB weapon handling","Recoil Control"],
      ["minecraft","Minecraft Fabric 1.21.1 survival temperature mods","Body Climate"],
      ["minecraft","An obscure Minecraft mod that improves abandoned villages","Lost Hamlet"],
      ["minecraft","An actively maintained alternative to a discontinued survival temperature mod","Climate Redux"],
    ] as const;
    for(const [game,query,want] of bench){
      calls=[]; const g={...findGame(game)!, ids:{modio:"1"}};
      const out=await searchMods({game:g,mode:"niche",query,providers:["modio"],providerFilters:{platform:"windows"}});
      assert.equal(out.results[0]?.mod.name,want,query+" | "+out.results.map(x=>x.mod.name+":"+x.score.total).join(", "));
      assert.ok(calls.length>0);assert.equal(calls[0]?.platform,"windows");
      if(query.includes("1.21.1")){assert.equal(calls[0]?.gameVersion,"1.21.1");assert.equal(calls[0]?.loader,"fabric");}
      if(query.includes("pitch-black"))assert.equal(out.corrections.black,undefined);
    }
  }finally{PROVIDERS.modio=before;}
});
test("keyless coverage stays partial, empty is not successful and unproven cached rows never leak",async()=>{
  const prior=PROVIDERS.modio;
  const g={...findGame("bonelab")!,ids:{modio:"1"}};
  store().putMods([mod("Old private flashlight","Previously fetched, scope unknown")]);
  try{
    PROVIDERS.modio={...prior,auth:"none",search:async()=>[mod("Public flashlight","Local public result",{extra:{discoveryCoverage:"stale",discoveryNote:"previously observed public listing"}})]};
    const req={query:"flashlight",mode:"search" as const,game:g,providers:["modio"]};
    const partial=await searchMods(req);
    assert.equal(partial.providers[0]?.status,"partial");
    assert.match(partial.providers[0]?.note??"",/previously observed/);
    assert.deepEqual(partial.results.map(r=>r.mod.name),["Public flashlight"]);
    PROVIDERS.modio.search=async()=>{throw new ProviderError("auth","No public local matches; global discovery needs authentication.");};
    const empty=await searchMods(req);
    assert.equal(empty.providers[0]?.status,"failed");assert.match(empty.providers[0]?.note??"",/authentication/);
    assert.equal(empty.results.length,0);
  }finally{PROVIDERS.modio=prior;}
});
test("explicit CurseForge pack persistence fails before any requests", async()=>{
  await assert.rejects(buildPack({game:findGame("minecraft")!,name:"test",size:8, experience:"temperature",include:["curseforge:55"]}),/transient discovery/);
});

test("mixed provider embedding requests and cached key texts exclude restricted catalogs",async()=>{
  const { saveConfig } = await import("../src/config.ts");
  const originals = {...PROVIDERS}, oldFetch = globalThis.fetch;
  const game={...findGame("minecraft")!, ids:{curseforge:"432",modio:"1",modrinth:"minecraft"}};
  const names=["CFSensitiveFixture","ModioPrivateFixture","PublicMRFixture"];
  const ids=["curseforge","modio","modrinth"] as const;
  let submitted:string[]=[];
  try{
    for (const [i,id] of ids.entries()) PROVIDERS[id]={...originals[id],auth:"none",search:async()=>[mod(names[i]!, "village ruins metadata "+names[i],{provider:id,game:"minecraft"})]};
    globalThis.fetch=async(_url,init)=>{
      const row=JSON.parse(String(init?.body)) as {input:string[]};
      submitted.push(...row.input); return Response.json({embeddings:row.input.map(()=>[1,2,3])});
    };
    saveConfig({embeddings:{url:"http://127.0.0.1:11234",model:"fixture-only"}});
    const r=await searchMods({game,query:"village",mode:"search",providers:[...ids]});
    assert.ok(r.results.some(v=>v.mod.name===names[0]) && r.results.some(v=>v.mod.name===names[1]));
    assert.ok(submitted.some(t=>t.includes(names[2]!)));
    const keys=store().q("SELECT k FROM kv WHERE k LIKE 'emb:%'").all();
    for(const name of names.slice(0,2)) { assert.ok(!JSON.stringify(submitted).includes(name));assert.ok(!JSON.stringify(keys).includes(name)); }
  }finally{for(const id of ids) PROVIDERS[id]=originals[id]; globalThis.fetch=oldFetch;saveConfig({embeddings:null});}
});

test("replacement query without original or niche reports missing context rather than inventing an alternative",async()=>{
  const r=await searchMods({query:"An actively maintained alternative to a discontinued mod",game:findGame("minecraft")!,mode:"search",providers:["modio"]});
  assert.equal(r.results.length,0);assert.match(r.notes[0]??"",/Name the discontinued project/); assert.equal(r.providers.length,0);
});

test("separate build and loader declarations are not same-file compatibility proof",async()=>{
  const {scoreMod}=await import("../src/discovery/rank.ts");
  const {parseRequest}=await import("../src/discovery/concepts.ts");
  const game=findGame("minecraft")!;
  const item=mod("Cold Survival","Body temperature survival",{game:"minecraft",gameVersions:["1.21.1","1.20.1"],loaders:["forge","fabric"],extra:{compatibilityPairs:[{gameVersion:"1.21.1",loader:"forge"},{gameVersion:"1.20.1",loader:"fabric"}]}});
  const ctx={parsed:parseRequest("temperature",game),game,gameVersion:"1.21.1",loader:"fabric",novelty:0,weights:{},idf:new Map()};
  const mixed=scoreMod(item,ctx);
  assert.ok(mixed.warnings.some(w=>w.includes("no single release confirmed")));assert.notEqual(mixed.factors.compatibility,1);
  const match=scoreMod(item,{...ctx,loader:"forge"});assert.equal(match.factors.compatibility,1);assert.ok(match.reasons.some(x=>x.includes("a listed file declares both")));
});

test("explicit platform cannot surface unfiltered hits from an unrelated provider",async()=>{
  const old=PROVIDERS.modrinth;
  try {
    PROVIDERS.modrinth={...old,search:async()=>assert.fail("should never query a provider that cannot enforce the requested platform")};
    const search=await searchMods({query:"Cool mod",game:findGame("minecraft")!,mode:"search",providers:["modrinth"],providerFilters:{platform:"android"}});
    assert.equal(search.results.length,0);assert.equal(search.providers[0]?.status,"skipped");
    assert.ok(search.notes.some(x=>x.includes("every requested filter")));
  }finally{PROVIDERS.modrinth=old;}
});
