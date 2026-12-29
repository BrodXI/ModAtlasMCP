import type { ProviderQuery, ModRecord, VersionRecord } from "../types.ts";
import { ProviderError } from "../types.ts";
import { getCredential } from "../credentials.ts";
import type { GameDef } from "../games.ts";
import type { Ctx, Provider } from "./base.ts";
import { cfChangelog, cfFiles, cfProject, cfSearch, discoverCurseforgeGame, validateCurseforgeCredential } from "./curseforge-api.ts";
import { getCurseForgeKeyless, searchCurseForgeKeyless, versionsCurseForgeKeyless } from "./curseforge-keyless.ts";
export { curseforgeRead, discoverCurseforgeGame, validateCurseforgeCredential } from "./curseforge-api.ts";

async function gameId(g:GameDef,ctx:Ctx){
  if(g.key==="minecraft")return 432;
  const id=g.ids.curseforge;if(id&&/^\d+$/.test(id))return Number(id);
  const match=await discoverCurseforgeGame(id||g.name,ctx);
  if(!match)throw new ProviderError("not_found","CurseForge does not list this game for the configured API key.");
  return Number(match.id);
}
type CFQuery=ProviderQuery & {classId?:string;category?:string;providerSort?:string};
async function projectId(id:string,ctx:Ctx){
  if(/^\d+$/.test(id))return id;
  return (await getCurseForgeKeyless(id,ctx)).id;
}
async function fallback<T>(e:unknown,ctx:Ctx,readPublic:(reason:string)=>Promise<T>):Promise<T>{
  if(!(e instanceof ProviderError)||ctx.signal?.aborted)throw e;
  if(e.kind==="auth"){
    // Never evade an individual project's refusal. Only switch to the public route on globally rejected credentials.
    let rejected=false;try{rejected=(await validateCurseforgeCredential(ctx)).status==="rejected";}catch{ctx.signal?.throwIfAborted();}
    if(!rejected)throw e;
  }else if(!["down","timeout","rate_limit"].includes(e.kind))throw e;
  try{return await readPublic(e.kind);}catch{ctx.signal?.throwIfAborted();throw e;}
}
function fallbackMod(m:ModRecord,reason:string):ModRecord{
  return {...m,extra:{...m.extra,discoveryCoverage:m.extra.discoveryCoverage==="stale"?"stale":"partial",
    discoveryNote:"Official CurseForge Core "+reason+"; using limited public metadata. "+String(m.extra.discoveryNote??"")}};
}
function fallbackVersion(v:VersionRecord,reason:string){return {...v,unread:true,discoveryCoverage:"partial",discoveryNote:"Official CurseForge Core "+reason+"; public file list only, dependencies unknown."};}
export const curseforge: Provider = {
  id:"curseforge",label:"CurseForge",auth:"optional",credential:"curseforge",
  coverage:"Official catalog and file relationships need an approved key. Keyless lookup and limited discovery use public sources and report coverage.",
  async search(q:CFQuery,game,ctx){
    if(!getCredential("curseforge"))return searchCurseForgeKeyless(q,game,ctx);
    try{
      const gid=await gameId(game,ctx);
      const r=await cfSearch({gameId:gid,query:q.text,gameVersion:q.gameVersion,loader:q.gameVersion?q.loader:undefined,
        classId:q.classId??(gid===432&&!q.category?6:undefined),category:q.category,
        sort:q.providerSort??(q.sort==="updated"?"lastUpdated":q.sort==="downloads"?"totalDownloads":"featured"),
        page:q.page??1,pageSize:Math.min(50,q.limit)},ctx);
      const localLoader=!q.gameVersion&&q.loader?q.loader.toLowerCase():null;
      const items=localLoader?r.items.filter(m=>m.loaders.includes(localLoader)):r.items;
      if(localLoader&&!items.length)throw new ProviderError("unsupported","No matching loader in this CurseForge result page. Supply a game version for catalog-level loader filtering.");
      return items.map(m=>({...m,game:game.key,...(localLoader?{extra:{...m.extra,discoveryCoverage:"partial",discoveryNote:"Loader checked on latest files of this result page; add a game version to filter the full catalog."}}:{})}));
    }catch(e){return fallback(e,ctx,async reason=>{
      const rows=await searchCurseForgeKeyless(q,game,ctx);if(!rows.length)throw e;
      return rows.map(m=>fallbackMod(m,reason));});}
  },
  async get(id,ctx){
    if(!getCredential("curseforge"))return getCurseForgeKeyless(id,ctx);
    try{return await cfProject(await projectId(id,ctx),ctx);}
    catch(e){return fallback(e,ctx,async reason=>fallbackMod(await getCurseForgeKeyless(id,ctx),reason));}
  },
  async versions(id,ctx){
    if(!getCredential("curseforge"))return versionsCurseForgeKeyless(id,ctx);
    try{const r=await cfFiles({projectId:await projectId(id,ctx),pageSize:50},ctx);return r.items.map(f=>f.version);}
    catch(e){return fallback(e,ctx,async reason=>{const rows=await versionsCurseForgeKeyless(id,ctx);if(!rows.length)throw e;return rows.map(v=>fallbackVersion(v,reason));});}
  },
  async changelog(id,ctx){
    if(!getCredential("curseforge"))throw new ProviderError("auth","CurseForge changelogs require the official API key.");
    const m=await cfProject(await projectId(id,ctx),ctx,false);
    if(typeof m.extra.mainFileId==="number"&&m.extra.mainFileId>0)return cfChangelog(m.id,m.extra.mainFileId,ctx);
    const f=(await cfFiles({projectId:m.id,pageSize:1},ctx)).items[0];return f?cfChangelog(m.id,f.version.id,ctx):null;
  },
};
