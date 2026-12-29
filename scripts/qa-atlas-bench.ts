// Reproducible transport + actual in-process MCP protocol benchmark. No user configuration.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
process.env.MODATLAS_HOME = mkdtempSync(join(tmpdir(), "atlas-bench-"));
for (const k of Object.keys(process.env)) if (/^(MODIO|CURSEFORGE|STEAM|NEXUS|GITHUB|GITLAB|MODRINTH)_/i.test(k)) delete process.env[k];
const { getJson, resetHosts } = await import("../src/util/http.ts");
const fmt = (n: number) => +n.toFixed(3);
const p = (arr: number[], q: number) => fmt([...arr].sort((a,b)=>a-b)[Math.ceil(arr.length*q)-1] ?? 0);
if (process.argv.includes("--live")) {
  // Direct HTTP; retries disabled; no source data written, no auth lookups, bodies never output.
  for (const [label,url] of [["CFWidget JEI","https://api.cfwidget.com/238222"],["mod.io anonymous games","https://api.mod.io/v1/games?_limit=1"]]) {

    try { const j = await getJson<{ id?: number }>(url!, { ttl: 0, timeout: 5500, retries: 0 });
      console.log(JSON.stringify({label,ok:true,projectId:j.id})); }
    catch(e) { const pe=e as {kind?:string;status?:number}; console.log(JSON.stringify({label,ok:false,kind:pe.kind,status:pe.status})); }
  }
} else {
  const {Client}=await import("@modelcontextprotocol/sdk/client/index.js");
  const {InMemoryTransport}=await import("@modelcontextprotocol/sdk/inMemory.js");
  const {createServer}=await import("../src/server.ts");
  const modio=process.argv.includes("--modio"), provider=modio?"modio":"curseforge";
  process.env.MODIO_API_KEY="0".repeat(32);
  process.env.CURSEFORGE_API_KEY="qa-fabricated"; // never transmitted: fetch replaced below
  const topics=["Quartz","Slate","Cobalt","Pebble","Marble","Basalt","Garnet","Beryl","Topaz","Flint","Moss","Amber"];
  let fetches=0;
  const cf=(i:number)=>({id:1000+i,gameId:432,name:topics[i]+" Survival",slug:"qa-"+i,authors:[{id:3,name:"QA Author"}],summary:"A survival temperature mod",links:{websiteUrl:"https://www.curseforge.com/minecraft/mc-mods/qa-"+i},categories:[{id:1,name:"Survival"}],dateCreated:"2024-01-01T00:00:00Z",dateModified:"2026-01-01T00:00:00Z",dateReleased:"2026-01-01T00:00:00Z",downloadCount:100,thumbsUpCount:5,isAvailable:true,allowModDistribution:false,latestFiles:[],latestFilesIndexes:[{gameVersion:"1.21.1",modLoader:4}],screenshots:[]});
  globalThis.fetch=async(input)=>{
    const u=new URL(String(input)); fetches++; await delay(4);
    if (modio) {
      if (!(u.hostname==="api.mod.io" || u.hostname.endsWith(".modapi.io"))) throw new Error("Unexpected fixture host");
      const game={id:42,name:"BONELAB",name_id:"bonelab",status:1,visible:1,api_access_options:1};
      const q=u.searchParams.get("_q")??u.searchParams.get("name-lk")??"";
      const i=topics.findIndex(w=>q.toLowerCase().includes(w.toLowerCase()));
      const row=(n:number)=>({id:1000+n,game_id:42,name:topics[n]+" Survival",name_id:"qa-"+n,profile_url:"https://mod.io/g/bonelab/m/qa-"+n,summary:"A survival mod",description_plaintext:"A survival mod",description:"A survival mod",status:1,visible:1,submitted_by:{id:3,username:"QA Author"},tags:[{name:"Survival"}],date_added:1710000000,date_updated:1760000000,date_live:1710000000,dependencies:false,maturity_option:0,platforms:[{platform:"windows"}],stats:{downloads_total:100,ratings_positive:6,ratings_negative:0,subscribers_total:25,ratings_weighted_aggregate:99}});
      const page=(data:unknown[])=>Response.json({data,result_count:data.length,result_total:data.length,result_offset:Number(u.searchParams.get("_offset")??0),result_limit:Number(u.searchParams.get("_limit")??25)});
      if(u.pathname.endsWith("/games"))return page([game]);
      if(u.pathname.endsWith("/games/42"))return Response.json(game);
      if(u.pathname.endsWith("/mods"))return page(i<0?[]:[row(i)]);
      if(u.pathname.match(/\/mods\/\d+$/))return Response.json(row(Number(u.pathname.split("/").at(-1))-1000));
      throw new Error("Unexpected fixture route "+u.pathname);
    }
    if(u.hostname!=="api.curseforge.com") throw new Error("Unexpected fixture host");
    const i=topics.findIndex(w=>(u.searchParams.get("searchFilter")??"").toLowerCase().includes(w.toLowerCase()));
    if(u.pathname.endsWith("/mods/search")) return Response.json({data:i<0?[]:[cf(i)],pagination:{resultCount:i<0?0:1,totalCount:i<0?0:1,index:0,pageSize:50}});
    if(u.pathname.endsWith("/description"))return Response.json({data:"A survival temperature mod"});
    if(u.pathname.match(/\/mods\/\d+$/))return Response.json({data:cf(Number(u.pathname.split("/").at(-1))-1000)});
    if(u.pathname.endsWith("/categories"))return Response.json({data:[]});
    throw new Error("Unexpected fixture route "+u.pathname);
  };
  const c=new Client({name:"qa-bench",version:"1"}), s=createServer(), [ca,sa]=InMemoryTransport.createLinkedPair();
  await Promise.all([s.connect(sa),c.connect(ca)]);
  const cpu0=process.cpuUsage(), start=performance.now(), rss0=process.memoryUsage().rss; let peak=rss0;
  const steady=process.argv.includes("--steady");
  let totalCorrect=0;
  for(const tier of ["cold","warm"]){
    const times:number[]=[], bytes:number[]=[]; let correct=0,noFetch=0;const initial=fetches;
    for(const [i,name] of topics.entries()){
      if(!steady) resetHosts(); // independent vs continuous (--steady preserves pacing and credential cache)
      const before=fetches,now=performance.now();
      const out=await c.callTool({name:"search_mods",arguments:{query:name+" Survival",game:modio?"bonelab":"minecraft",providers:[provider],style:"exact",depth:"quick",limit:1}});
      const text=(out.content as {text?:string}[])[0]?.text??"";
      times.push(performance.now()-now); bytes.push(Buffer.byteLength(JSON.stringify(out)));
      if(!out.isError && text.includes((modio?"modio:42/":"curseforge:")+(1000+i)))correct++;
      if(before===fetches)noFetch++;
      peak=Math.max(peak,process.memoryUsage().rss);
    }
    totalCorrect+=correct;
    console.log(JSON.stringify({provider,steady,tier,trials:topics.length,p50ms:p(times,.5),p95ms:p(times,.95),network:fetches-initial,zeroNetworkTrials:noFetch,exactTop1:correct,p50McpBytes:p(bytes,.5)}));
  }
  const cpu=process.cpuUsage(cpu0);
  console.log(JSON.stringify({provider,processCpuMs:fmt((cpu.user+cpu.system)/1000),wallMs:fmt(performance.now()-start),rssStartMiB:fmt(rss0/1048576),peakSampledRssMiB:fmt(peak/1048576),method:"12 distinct synthetic queries per tier; 4 ms fetch, no WAN. RSS sampled after each request."}));
  await c.close(); await s.close();
  if(totalCorrect!==topics.length*2) throw new Error("Benchmark result validation failed; timings are not comparable. Inspect the synthetic fixtures and provider responses.");
}
