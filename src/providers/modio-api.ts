import { ProviderError, type ModRecord, type ProviderQuery, type VersionRecord } from "../types.ts";
import type { Ctx } from "./base.ts";
import { asMod, asVersion, bad, dependency, facet, fileSummary, gameSummary, id, list, media, natural, obj, publicGame, publicMod, stats, str, type Row } from "./modio-api-shapes.ts";

type Param = string|number|undefined;
export type ModioRead = (path:string,params:Record<string,Param>,ctx:Ctx,platform?:string)=>Promise<unknown>;
export type ModioView = "games"|"game"|"topGames"|"mods"|"mod"|"popular"|"files"|"file"|"tags"|"dependencies"|"comments"|"stats"|"metadata"|"modTags"|"events"|"team"|"collections"|"dependants"|"media";
export interface ModioOptions {view:ModioView;gameId?:number;modId?:number;fileId?:number;limit?:number;offset?:number;query?:string;platform?:string;providerSort?:string;ids?:number[];authorId?:number;updatedSince?:number;match?:"words"|"exact"|"contains";tags?:string[]}
const bounded=(v:unknown,def:number,min:number,max:number): number => v===undefined?def:Number.isSafeInteger(v)&&Number(v)>=min&&Number(v)<=max?Number(v):bad("invalid pagination or identifier");
const norm=(s:string)=>s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/[^\p{L}\p{N}]/gu,"");
const known = new Set(["source","windows","mac","linux","android","ios","xboxone","xboxseriesx","ps4","ps5","switch","switch2","oculus","windowsserver","linuxserver"]);
export function platformName(p:string|undefined):string|undefined {
  if(!p)return undefined;
  const s=p.trim().toLowerCase();
  if(!known.has(s)) throw new ProviderError("unsupported","Use an official mod.io platform code (for example windows, android or oculus). A platform build does not certify headset or multiplayer compatibility.");
  return s;
}
const sorts:Record<string,string>={name:"name",newest:"-date_live",updated:"-date_updated",downloads:"-downloads_total",trending:"-downloads_today",rating:"-ratings_weighted_aggregate",subscribers:"-subscribers_total",popular:"-subscribers_total"};
const sort=(s?:string)=>!s||s==="relevance"?undefined:Object.hasOwn(sorts,s)?sorts[s]:bad("unsupported sort");
function textFilter(x:unknown,cap=200):string|undefined {if(x===undefined||x===null||x==="")return undefined;if(typeof x!=="string" || x.length>cap || /[\x00-\x1f]/.test(x))bad("invalid search filter");return String(x).trim()||undefined;}
export interface ModioPage {rows:Row[];offset:number;limit:number;total:number;next:number|null}
function page(x:unknown, offset:number, limit:number):ModioPage {
  const b=obj(x);
  if(!Array.isArray(b.data))bad("missing result array");
  const rows=list(b.data).map(obj), total=natural(b.result_total),count=natural(b.result_count),off=natural(b.result_offset),actualLimit=natural(b.result_limit);
  // With nothing to return, mod.io reports its default limit of 100 instead of the one asked for.
  if(total===null||off!==offset||count!==rows.length||rows.length>limit||actualLimit===null || (rows.length>0 && actualLimit>limit) || rows.length>actualLimit || (rows.length>0 && total<offset+rows.length))
    // The numbers say which rule failed. Anything that is not a whole number shows as "invalid".
    return bad("inconsistent pagination envelope (asked offset "+offset+" limit "+limit+"; got rows "+rows.length+", "+
      Object.entries({count,offset:off,limit:actualLimit,total}).map(([k,v])=>"result_"+k+" "+(v??"invalid")).join(", ")+")");
  if(rows.length===0 && offset<total)bad("non-advancing result page");
  return {rows,offset,limit:Math.min(actualLimit,limit),total,next:rows.length && offset+rows.length<total?offset+rows.length:null};
}


function liveFile(p:Row,platform?:string):number|null{
  if(!platform)return null;
  const b=list(p.platforms).map(obj).find(x=>x.platform===platform&&natural(x.modfile_live));return b?id(b.modfile_live):null;
}
function supportsFile(f:Row,p:Row,platform?:string):boolean{
  if(!platform)return true;
  return liveFile(p,platform)===id(f.id) || list(f.platforms).map(obj).some(x=>x.platform===platform && x.status===1);
}
export interface VisibilityChanges {game?(gameId:number):void;project?(id:string):void}
export function makeModioApi(read:ModioRead, changes:VisibilityChanges={}) {
 const checkGame=(g:Row)=>{const gid=id(g.id);if(publicGame(g))return true;changes.game?.(gid);return false;};
 const publicModRow=(v:Row,gid:number)=>{if(id(v.game_id)!==gid)bad("project game mismatch");if(publicMod(v))return true;changes.project?.(gid+"/"+id(v.id));return false;};
 const revoked=(e:unknown)=>e instanceof ProviderError && [403,404,410].includes(e.status??0);
 const paged=async(path:string,p:Record<string,Param>,ctx:Ctx,platform?:string)=>page(await read(path,p,ctx,platform),Number(p._offset??0),Number(p._limit??25));
 const getGame=async(gid:number,ctx:Ctx)=>{gid=id(gid);const g=obj(await read("/games/"+gid,{},ctx).catch(e=>{if(revoked(e))changes.game?.(gid);throw e}));if(id(g.id)!==gid)bad("game identity mismatch");if(!checkGame(g))throw new ProviderError("unsupported","mod.io game is not public or has not enabled third-party API access");return g;};
 const resolve=async(name:string,ctx:Ctx):Promise<Row|null>=>{
   const term=textFilter(name);if(!term)return null;
   if(/^\d+$/.test(term)){try{return await getGame(id(Number(term)),ctx)}catch(e){if(e instanceof ProviderError&&e.kind==="not_found")return null;throw e}}
   const slug=term.toLowerCase().replace(/\s+/g,"-");
   const exact=await paged("/games",{name_id:slug,_limit:2},ctx);
   const bySlug=exact.rows.filter(g=>checkGame(g)&&str(g.name_id).toLowerCase()===slug);
   if(bySlug.length===1)return bySlug[0]!;
   const broad=await paged("/games",{_q:term,_limit:20},ctx);
   const byName=broad.rows.filter(g=>checkGame(g)&&(norm(str(g.name))===norm(term)||norm(str(g.name_id))===norm(term)));
   return byName.length===1?byName[0]!:null;
 };
  const getProject=async(gid:number,mid:number,ctx:Ctx,platform?:string)=>{
   const row=obj(await read("/games/"+id(gid)+"/mods/"+id(mid),{},ctx,platform).catch(e=>{if(revoked(e))changes.project?.(gid+"/"+mid);throw e}));
   if(id(row.id)!==mid)bad("project identity mismatch");
   if(!publicModRow(row,gid))throw new ProviderError("not_found","mod.io project not public");
   return row;
 };
 const direct=async(path:string,gid:number,ctx:Ctx)=>{
   let offset=0;const deps:ReturnType<typeof dependency>[]=[];const seen=new Set<string>();
   for(let n=0;n<3;n++){const p=await paged(path+"/dependencies",{recursive:"false",_limit:50,_offset:offset},ctx);
     let omitted=false;for(const r of p.rows){if(!publicModRow(r,gid)){omitted=true;continue;} const d=dependency(r,gid);if(!seen.has(d.uid!)){deps.push(d);seen.add(d.uid!)}}
     if(omitted||p.next===null)return {deps,unread:omitted};offset=p.next;}
   return {deps,unread:true};
 };
 const files=async(gid:number,mid:number,ctx:Ctx)=>{
   const path="/games/"+id(gid)+"/mods/"+id(mid);
   // The shared versions interface has no cursor; do not silently represent truncated history as complete.
   let offset=0;const rows:Row[]=[];
   for(let n=0;n<3;n++){const p=await paged(path+"/files",{_limit:50,_offset:offset,_sort:"-date_added"},ctx);
     for(const f of p.rows){if(id(f.mod_id)!==mid)bad("file project mismatch");rows.push(f)}
     if(p.next===null)return rows;offset=p.next;}
   throw new ProviderError("unsupported","Release history exceeds 150 files; page the mod.io files view instead.");
 };
 const versions=async(gid:number,mid:number,ctx:Ctx):Promise<VersionRecord[]>=>{
   await getGame(gid,ctx);await getProject(gid,mid,ctx);
   const rows=await files(gid,mid,ctx);if(!rows.length)return [];
   const dep=await direct("/games/"+gid+"/mods/"+mid,gid,ctx).catch((e:unknown)=>{if(ctx.signal?.aborted||!(e instanceof ProviderError)||e.kind==="cancelled")throw e;return {deps:[],unread:true};});
   return rows.map(r=>asVersion(r,dep.deps,dep.unread));
 };
 const search=async(q:ProviderQuery & {platform?:string;providerSort?:string;category?:string},g:Row,gameKey:string,ctx:Ctx):Promise<ModRecord[]>=>{
   if(q.loader||q.gameVersion)throw new ProviderError("unsupported","mod.io has no universal loader or game-version field. Inspect official tags and author declarations without assuming compatibility.");
   const gid=id(g.id),limit=bounded(q.limit,20,1,100),offset=(bounded(q.page,1,1,10000)-1)*limit;
   const terms=[...new Set([...(q.tags??[]),...(q.category?[q.category]:[])])].map(t=>textFilter(t,80)!);
   if(terms.length>12||terms.some(t=>!t||t.includes(",")))bad("invalid tag filters");
   const query=textFilter(q.text);
   const p=await paged("/games/"+gid+"/mods",{_q:query,_limit:limit,_offset:offset,_sort:sort(q.providerSort??q.sort),tags:terms.length?terms.join(","):undefined},ctx,platformName(q.platform));
      const platform=platformName(q.platform);
   const result=p.rows.filter(r=>publicModRow(r,gid)&&(!platform||liveFile(r,platform)!==null)).map(r=>asMod(r,gameKey));
   if(p.rows.length&&!result.length)throw new ProviderError("unsupported","The mod.io page contained no shareable public records verified for the requested filters");
   if(p.rows.length!==result.length)for(const r of result){r.extra.discoveryCoverage="partial";r.extra.discoveryNote="Some provider records were withheld because public visibility or the requested live platform build could not be verified.";}
   if(!q.providerSort && (!q.sort||q.sort==="relevance")&&query)result.sort((a,b)=>Number(norm(b.name)===norm(query))-Number(norm(a.name)===norm(query)));
   return result;
 };
 const inspect=async(o:ModioOptions,ctx:Ctx)=>{
   const use:Record<ModioView,string>={
     games:"query offset limit",topGames:"query offset limit",game:"gameId",
     mods:"gameId query match ids authorId updatedSince tags providerSort platform offset limit",
     popular:"gameId query match ids authorId updatedSince tags platform offset limit",
     mod:"gameId modId platform",media:"gameId modId platform",files:"gameId modId platform offset limit",file:"gameId modId fileId platform",
     tags:"gameId offset limit",dependencies:"gameId modId platform offset limit",stats:"gameId modId platform",
     comments:"gameId modId offset limit",metadata:"gameId modId offset limit",modTags:"gameId modId offset limit",events:"gameId modId offset limit",
     team:"gameId modId offset limit",collections:o.modId===undefined?"gameId query offset limit":"gameId modId offset limit",dependants:"gameId modId offset limit"
   };
   if(!Object.hasOwn(use,o.view))throw new ProviderError("unsupported","Unknown mod.io read operation");
   const allowed=new Set(["view",...use[o.view].split(" ")]);
   if(Object.entries(o).some(([k,v])=>v!==undefined&&!allowed.has(k)))throw new ProviderError("unsupported","Unsupported filter for mod.io "+o.view+"; no unfiltered request was sent.");
   const {view}=o,limit=bounded(o.limit,15,1,50),off=bounded(o.offset,0,0,1_000_000),plat=platformName(o.platform),q=textFilter(o.query);
   const base={source:"mod.io",untrustedContent:true,platform:plat??null};
   const single=(data:unknown)=>({...base,data,coverage:"single-record",nextOffset:null});
   const multi=async(path:string,params:Record<string,Param>,fn:(r:Row)=>unknown,allow:((r:Row)=>boolean)=()=>true)=>{
     const p=await paged(path,{...params,_limit:limit,_offset:off},ctx,plat);const rows=p.rows.filter(allow);
     return {...base,data:rows.map(fn),coverage:p.next!==null||off>0||rows.length!==p.rows.length?"partial":"complete-page",offset:off,limit:p.limit,providerTotal:p.total,nextOffset:p.next,withheld:p.rows.length-rows.length,withheldNote:rows.length===p.rows.length?null:"Records on this page lacked verified visibility or the requested platform evidence."};
   };
   if(view==="games"||view==="topGames")return multi("/games",{_q:q,_sort:view==="topGames"?"-mods_count_total":undefined},gameSummary,checkGame);
   const gid=id(o.gameId), g=await getGame(gid,ctx),gp="/games/"+gid;
   if(view==="game")return single(gameSummary(g));
   if(view==="tags")return multi(gp+"/tags",{},r=>facet(view,r),r=>r.hidden!==true);
   if(view==="collections"&&!o.modId)return multi(gp+"/collections",{_q:q},r=>facet(view,r),r=>r.status===1 && (r.visible===true||r.visible===1));
   const presentation=(m:Row)=>{const a=asMod(m,str(g.name_id));return {id:a.id,name:a.name,author:a.author,summary:a.summary,url:a.url,tags:a.tags.slice(0,15),downloads:a.downloads,updatedAt:a.updatedAt,platformBuilds:a.extra.platformBuilds};};
   if(view==="mods"||view==="popular"){
     if(o.ids && (o.ids.length<1 || o.ids.length>50))bad("IDs must contain 1–50 items");
          const mode=o.match??"words";if(!["words","exact","contains"].includes(mode))bad("invalid match mode");
     if(o.tags && (o.tags.length>12 || o.tags.some(t=>!textFilter(t,80)||t.includes(","))))bad("invalid tags");
     if(mode==="contains" && q?.includes("*"))bad("wildcards are not allowed inside a literal name search");
     const sorting=view==="popular"?"-subscribers_total":sort(o.providerSort);
     const result=await multi(gp+"/mods",{_q:mode==="words"?q:undefined,name:mode==="exact"?q:undefined,"name-lk":mode==="contains"&&q?"*"+q+"*":undefined,
       "id-in":o.ids?.map(id).join(","),submitted_by:o.authorId===undefined?undefined:id(o.authorId),
       "date_updated-min":o.updatedSince===undefined?undefined:bounded(o.updatedSince,0,0,253402300799),tags:o.tags?.join(","),_sort:sorting},presentation,r=>publicModRow(r,gid)&&(!plat||liveFile(r,plat)!==null));
     return {...result,order:sorting??"provider-default"};
   }
   const mid=id(o.modId),mp=gp+"/mods/"+mid,project=await getProject(gid,mid,ctx,plat);
   if(plat && !["file","files"].includes(view) && !liveFile(project,plat))throw new ProviderError("unsupported","No verified live mod.io file for the requested platform; compatibility is unknown.");
   if(view==="mod")return single(asMod(project,str(g.name_id)));
   if(view==="media")return single(media(project.media));
   if(view==="file"){const fid=id(o.fileId),f=obj(await read(mp+"/files/"+fid,{},ctx,plat));if(id(f.id)!==fid||id(f.mod_id)!==mid)bad("file identity mismatch");if(!supportsFile(f,project,plat))throw new ProviderError("unsupported","No approved or live file evidence for this platform.");return single(fileSummary(f));}
   if(view==="files")return multi(mp+"/files",{_sort:"-date_added"},f=>{if(id(f.mod_id)!==mid)bad("file identity mismatch");return fileSummary(f);},f=>supportsFile(f,project,plat));
   if(view==="stats"){const s=obj(await read(mp+"/stats",{},ctx,plat));if(id(s.mod_id)!==mid)bad("stats identity mismatch");return single(stats(s));}
   if(view==="dependencies")return multi(mp+"/dependencies",{recursive:"false"},r=>dependency(r,gid),r=>publicModRow(r,gid));
   const paths={comments:"comments",metadata:"metadatakvp",modTags:"tags",events:"events",team:"team",collections:"collections",dependants:"dependants"} as const;
   if(!Object.hasOwn(paths,view))bad("unknown read operation");
   return multi(mp+"/"+paths[view as keyof typeof paths],view==="events"?{_sort:"-date_added"}:{},r=>facet(view,r),r=>(view!=="collections"&&view!=="dependants")||(r.status===1&&(r.visible===true||r.visible===1)));
 };
 const lookupSlug=async(gid:number,slug:string,ctx:Ctx)=>{const p=await paged("/games/"+id(gid)+"/mods",{name_id:slug,_limit:2},ctx);const found=p.rows.filter(r=>publicModRow(r,gid)&&str(r.name_id)===slug);return found.length===1?found[0]!:null;};
 return {getGame,resolve,getProject,lookupSlug,search,versions,files,inspect};
}

/** A 403 on a resource could revoke visibility. Only a catalog-wide denial allows the public index. */
export const globalModioDenied = (code:number|null,path:string) => code===403 && path==="/games";
export class ModioCatalogDenied extends ProviderError {}
export function fallbackCause(error:unknown, ctx:Ctx):string|null {
  if(ctx.signal?.aborted || !(error instanceof ProviderError))return null;
  if(error.kind==="auth"&&(error.status===null||error.status===401||error instanceof ModioCatalogDenied))return "Live mod.io credentials unavailable, expired or rejected";
  if(["timeout","down","rate_limit"].includes(error.kind))return "Live mod.io "+error.kind;
  return null;
}
