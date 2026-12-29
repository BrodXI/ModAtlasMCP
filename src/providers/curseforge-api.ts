import { getCredential } from "../credentials.ts";
import { ProviderError, type ModRecord } from "../types.ts";
import type { Ctx } from "./base.ts";
import { getJson, qs } from "../util/http.ts";
import { similarity } from "../util/text.ts";
import { LOADER, clean, fail, fileView, idNumber, list, modRecord, object, type Obj } from "./curseforge-api-model.ts";

const API="https://api.curseforge.com/";
const SORT:Readonly<Record<string,number>>=Object.freeze({featured:1,popularity:2,lastupdated:3,name:4,author:5,totaldownloads:6,category:7,gameversion:8,earlyaccess:9,featuredreleased:10,releaseddate:11,rating:12});
const exactName=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
const lower=(s:string)=>s.replace(/[-_\s]/g,"").toLowerCase();
const arg=(x:unknown,name:string,max=180):string|undefined=>{
  if(x==null||x==="")return undefined;
  if(typeof x!=="string"||x.length>max||/[\0-\x1f]/.test(x))return fail("invalid CurseForge "+name);
  return x.trim()||undefined;
};
const optionalId=(x:unknown,name:string)=>x==null?undefined:idNumber(x,name);
async function call(path:string,ctx:Ctx,body?:Obj,version:"v1"|"v2"="v1"):Promise<Obj>{
  const key=getCredential("curseforge");
  if(!key)throw new ProviderError("auth","CurseForge Core requires your approved developer API key.");
  try{
    const r=await getJson<unknown>(API+version+path,{headers:{"x-api-key":key,...(body?{"content-type":"application/json"}:{})},
      ...(body?{method:"POST",body:JSON.stringify(body)}:{}), ttl:0, timeout:8000, maxBytes:10e6, ...ctx});
    const o=object(r); if(!("data" in o))return fail("CurseForge response has no data field"); return o;
  }catch(e){ // Provider error bodies are untrusted and can echo arbitrary text, including credentials.
    if(e instanceof ProviderError)throw new ProviderError(e.kind,"CurseForge: "+e.kind+(e.status?" (HTTP "+e.status+")":""),e.status);
    throw new ProviderError("down","CurseForge request failed");
  }
}
export async function validateCurseforgeCredential(ctx:Ctx={}):Promise<{status:"missing"|"valid"|"rejected"}>{
  if(!getCredential("curseforge"))return {status:"missing"};
  try{const r=await call("/games?pageSize=1&index=0",ctx);list(r.data);return {status:"valid"};}
  catch(e){ if(e instanceof ProviderError&&e.kind==="auth")return {status:"rejected"};throw e; }
}
function paging(a:Obj,def=20){
  const size=idNumber(a.pageSize??def,"pageSize"),page=idNumber(a.page??1,"page");
  if(size>50 || page*size>10000)return fail("CurseForge pageSize must be 1..50 and page * pageSize must be <=10000");
  return {index:(page-1)*size, pageSize:size};
}
function next(r:Obj,p:{index:number;pageSize:number},count:number){
  const pg=r.pagination==null?null:object(r.pagination); const total=pg?.totalCount;
  if(total!=null && (typeof total!=="number"||!Number.isSafeInteger(total)||total<0))return fail("invalid CurseForge pagination total");
  if(pg?.index!=null&&pg.index!==p.index)return fail("CurseForge returned a different page");
  if(pg?.resultCount!=null&&pg.resultCount!==count)return fail("CurseForge result count mismatch");
  const hasMore=typeof total==="number"?p.index+count<total:count===p.pageSize;
  const reachable=p.index+p.pageSize*2<=10000;
  if(hasMore && count<p.pageSize) return fail("inconsistent CurseForge short page");
  return {...p,totalCount:typeof total==="number"?total:null,resultCount:count,nextPage:hasMore&&reachable?p.index/p.pageSize+2:null,
    truncatedAtProviderLimit:hasMore&&!reachable};
}
function game(x:unknown){const g=object(x);return {id:String(idNumber(g.id)),name:clean(g.name)||fail("missing CurseForge game name"),slug:clean(g.slug),status:g.status??null,apiStatus:g.apiStatus??null};}
async function games(a:Obj,ctx:Ctx){
  const p=paging(a,50),r=await call("/games?"+qs(p),ctx),items=list(r.data).map(game);return {items,pagination:next(r,p,items.length)};
}
export async function discoverCurseforgeGame(name:string,ctx:Ctx):Promise<{id:string;name:string;slug?:string}|null>{
  if(!getCredential("curseforge")||!name.trim())return null;
  if(/^\d+$/.test(name)){
    try{return game((await call("/games/"+idNumber(name),ctx)).data);}catch(e){if(e instanceof ProviderError&&e.kind==="not_found")return null;throw e;}
  }
  const target=exactName(name);
  for(let page=1;page<=200;page++){
    const r=await games({page,pageSize:50},ctx);const found=r.items.find(g=>exactName(g.slug)===target||exactName(g.name)===target);
    if(found)return {id:found.id,name:found.name,slug:found.slug};
    if(!r.pagination.nextPage){if(r.pagination.truncatedAtProviderLimit)throw new ProviderError("unsupported","Game not found inside CurseForge's 10,000-result window; use its numeric ID.");return null;}
  }
  return null;
}
function category(x:unknown){const c=object(x);return {id:idNumber(c.id),name:clean(c.name),slug:clean(c.slug),isClass:c.isClass===true,classId:c.classId===0?null:optionalId(c.classId,"classId")??null,parentCategoryId:(c.parentCategoryId==null||c.parentCategoryId===0)?null:idNumber(c.parentCategoryId)};}
async function categoryList(gameId:number,classId:number|undefined,classesOnly:boolean,ctx:Ctx){
  const r=await call("/categories?"+qs({gameId,classId,classesOnly:classesOnly?"true":undefined}),ctx);
  return list(r.data).map(category);
}
async function catId(x:unknown,g:number,c:number|undefined,isClass:boolean,ctx:Ctx):Promise<number|undefined>{
  if(x==null || x==="")return undefined;
  if(typeof x==="number"||typeof x==="string"&&/^\d+$/.test(x))return idNumber(x);
  const name=arg(x,"category"); const items=await categoryList(g,c,isClass,ctx);
  const hits=items.filter(k=>(!isClass||k.isClass)&&(exactName(k.name)===exactName(name??"")||exactName(k.slug)===exactName(name??"")));
  if(hits.length!==1)throw new ProviderError("not_found",hits.length?"Ambiguous CurseForge category; pass a numeric ID and class.":"CurseForge category not found for this game.");
  return hits[0].id;
}
async function gameId(a:Obj,ctx:Ctx){
  if(a.gameId!=null)return idNumber(a.gameId,"gameId");
  const n=arg(a.game,"game");if(!n)return fail("CurseForge requires gameId or game");
  const g=await discoverCurseforgeGame(n,ctx); if(!g)throw new ProviderError("not_found","CurseForge game not found");return idNumber(g.id);
}
function loaderId(x:unknown):number|undefined{
  if(x==null||x==="")return undefined;const name=lower(arg(x,"loader")!);
  return Object.hasOwn(LOADER,name)?LOADER[name]:fail("CurseForge does not define that loader");
}
export async function cfSearch(a:Obj,ctx:Ctx){
  const gid=await gameId(a,ctx),p=paging(a);
  const cls=await catId(a.classId,gid,undefined,true,ctx),cat=await catId(a.category,gid,cls,false,ctx);
  const sort=arg(a.sort,"sort")??"featured", sortKey=lower(sort);if(!Object.hasOwn(SORT,sortKey))return fail("Unknown CurseForge sort: use featured, popularity, lastUpdated, name, author, totalDownloads, category, gameVersion, earlyAccess, featuredReleased, releasedDate or rating");
  const order=a.sortOrder??"desc"; if(order!=="asc"&&order!=="desc")return fail("Unknown CurseForge sortOrder");
  const match=a.match??"partial"; if(!["partial","exact","fuzzy"].includes(String(match)))return fail("Unknown CurseForge match mode");
  const text=arg(a.query,"query"),slug=arg(a.slug,"slug"),version=arg(a.gameVersion,"gameVersion"),loader=loaderId(a.loader);
  if(loader!=null && !version) return fail("CurseForge loader search requires a gameVersion");
  if(match!=="partial"&&!text&&!slug)return fail("Exact/fuzzy search requires a query or slug");
  const params={gameId:gid,classId:cls,categoryId:cat,gameVersion:version,modLoaderType:loader,slug,
    authorId:optionalId(a.authorId,"authorId"),primaryAuthorId:optionalId(a.primaryAuthorId,"primaryAuthorId"),
    gameVersionTypeId:optionalId(a.gameVersionTypeId,"gameVersionTypeId"),sortField:SORT[sortKey],sortOrder:order,...p};
  const read=(s?:string)=>call("/mods/search?"+qs({...params,searchFilter:s}),ctx);
  let r=await read(text),rows=list(r.data), broadened=false;
  if(match==="fuzzy" && !rows.length && text && text.length>=5 && !slug && !p.index){
    const prefix=text.slice(0,Math.min(5,Math.floor(text.length/2)));
    r=await read(prefix);rows=list(r.data);broadened=true;
  }
  const meta=next(r,p,rows.length);let items=rows.map(raw=>modRecord(raw,null));
  if(items.some(m=>m.extra.gameId!==gid || (cls!=null && m.extra.classId!=null && m.extra.classId!==cls) || (slug!=null && String(m.extra.slug).toLowerCase()!==slug.toLowerCase())))return fail("CurseForge returned an unrelated game, class or slug");
  const wanted=exactName(text??slug??"");
  if(match!=="partial"&&!wanted)return fail("Exact/fuzzy CurseForge query needs letters or numbers");
  if(match==="exact")items=items.filter(m=>exactName(m.name)===wanted||exactName(String(m.extra.slug))===wanted);
  if(match==="fuzzy")items=items.map(m=>({m,s:Math.max(similarity(wanted,m.name),similarity(wanted,String(m.extra.slug)))})).filter(x=>x.s>=0.55).sort((a,b)=>b.s-a.s).map(x=>x.m);
  return {items,pagination:meta,match,broadened,coverage:match==="partial"?"provider page":"filtered provider candidate page; not an exhaustive name index"};
}
function ids(x:unknown,label:string,min=1):number[]{
  if(!Array.isArray(x)||!x.length||x.length>50)return fail(label+" must contain 1..50 numbers");return [...new Set(x.map(n=>idNumber(n,label,min)))];
}
export async function cfProject(projectId:unknown,ctx:Ctx,description=true):Promise<ModRecord>{
  const id=idNumber(projectId,"projectId"),r=await call("/mods/"+id,ctx);
  const m=modRecord(r.data,null,true);
  if(m.id!==String(id))return fail("CurseForge returned a different project");
  if(description)try{const d=await call("/mods/"+id+"/description",ctx);if(typeof d.data!=="string")return fail("Malformed CurseForge description");m.body=clean(d.data,60000)||null;}
  catch(e){if(ctx.signal?.aborted||!(e instanceof ProviderError)||e.kind==="cancelled"||e.kind==="auth")throw e;m.extra.discoveryCoverage="partial";m.extra.discoveryNote="Project description unavailable ("+e.kind+").";}
  return m;
}
function distribution(m:ModRecord):boolean|null{return typeof m.extra.allowDistribution==="boolean"?m.extra.allowDistribution:null;}
export async function cfFiles(a:Obj,ctx:Ctx,parent?:ModRecord){
  const id=idNumber(a.projectId,"projectId"),p=paging(a,50);
  const [r,m]=await Promise.all([call("/mods/"+id+"/files?"+qs({...p,gameVersion:arg(a.gameVersion,"gameVersion"),modLoaderType:loaderId(a.loader),gameVersionTypeId:optionalId(a.gameVersionTypeId,"gameVersionTypeId")}),ctx),parent??cfProject(id,ctx,false)]);
  const items=list(r.data).map(v=>fileView(v,distribution(m)));
  if(items.some(v=>v.modId!==id))return fail("CurseForge returned a file from a different project");
  return {items,pagination:next(r,p,items.length)};
}
export async function cfChangelog(project:unknown,file:unknown,ctx:Ctx){
  const id=idNumber(project,"projectId"),fid=idNumber(file,"fileId");
  const r=await call("/mods/"+id+"/files/"+fid+"/changelog",ctx);if(typeof r.data!=="string")return fail("Malformed CurseForge changelog");
  return clean(r.data,8000)||null;
}
export async function curseforgeRead(operation:string,a:Obj,ctx:Ctx={}):Promise<unknown>{
  const gameScope=["game","gameId"],pageScope=["page","pageSize"];
  const allowed:Readonly<Record<string,string[]>>={
    validate:[],games:pageScope,categories:[...gameScope,...pageScope,"classId","classesOnly"],
    game_versions:[...gameScope,...pageScope,"gameVersionTypeId"],version_types:[...gameScope,...pageScope],
    search:[...gameScope,...pageScope,"category","classId","query","slug","match","sort","sortOrder","loader","gameVersion","gameVersionTypeId","authorId","primaryAuthorId"],
    featured:[...gameScope,"pageSize","ids","gameVersionTypeId"],project:["projectId"],
    files:["projectId",...pageScope,"gameVersion","gameVersionTypeId","loader"],file:["projectId","fileId"],changelog:["projectId","fileId"],
    projects_batch:["ids"],files_batch:["ids"],fingerprints:[...gameScope,"fingerprints"],
  };
  if(!Object.hasOwn(allowed,operation))throw new ProviderError("unsupported","Unknown CurseForge read operation");
  if(Object.keys(a).some(k=>a[k]!=null&&!allowed[operation].includes(k)))throw new ProviderError("unsupported","Unsupported filter for CurseForge "+operation+"; consult its documented inputs.");
  if(a.gameId!=null&&a.game!=null)return fail("Choose either gameId or game for CurseForge");
  switch(operation){
    case "validate":return validateCurseforgeCredential(ctx);
    case "games":return games(a,ctx);
    case "game_versions":{
      const gid=await gameId(a,ctx),p=paging(a,50),requested=optionalId(a.gameVersionTypeId,"gameVersionTypeId");
      const r=await call("/games/"+gid+"/versions",ctx,undefined,"v2");
      const rows=list(r.data).map(object).filter(v=>requested==null||v.type===requested).flatMap(v=>list(v.versions).map(i=>{
        const g=object(i);return {type:idNumber(v.type,"type",0),id:idNumber(g.id),name:clean(g.name),slug:clean(g.slug)};}));
      const items=rows.slice(p.index,p.index+p.pageSize);return {items,pagination:next({pagination:{totalCount:rows.length}},p,items.length)};
    }
    case "version_types":{
      const gid=await gameId(a,ctx),p=paging(a,50),r=await call("/games/"+gid+"/version-types",ctx),rows=list(r.data);
      const items=rows.slice(p.index,p.index+p.pageSize).map(raw=>{const v=object(raw);return {id:idNumber(v.id),name:clean(v.name),slug:clean(v.slug),status:v.status??null};});
      return {items,pagination:next({pagination:{totalCount:rows.length}},p,items.length)};
    }
    case "featured":{
      const gid=await gameId(a,ctx),limit=idNumber(a.pageSize??5,"pageSize");if(limit>20)return fail("Featured groups are limited to 20 each");
      const body={gameId:gid,excludedModIds:a.ids==null?[]:ids(a.ids,"ids"),gameVersionTypeId:optionalId(a.gameVersionTypeId,"gameVersionTypeId")};
      const r=object((await call("/mods/featured",ctx,body)).data);
      return Object.fromEntries(["featured","popular","recentlyUpdated"].map(k=>{const rows=list(r[k]),items=rows.slice(0,limit).map(v=>modRecord(v,null));
        if(items.some(m=>m.extra.gameId!==gid))return fail("CurseForge featured returned a different game");return [k,{total:rows.length,items}];}));
    }
    case "categories":{
      const gid=await gameId(a,ctx),p=paging(a,50),cls=await catId(a.classId,gid,undefined,true,ctx);
      const rows=await categoryList(gid,cls,a.classesOnly===true,ctx),items=rows.slice(p.index,p.index+p.pageSize);
      return {items,pagination:next({pagination:{totalCount:rows.length}},p,items.length)};
    }
    case "search":return cfSearch(a,ctx);
    case "project":return cfProject(a.projectId,ctx);
    case "files":return cfFiles(a,ctx);
    case "file":{
      const id=idNumber(a.projectId,"projectId"),f=idNumber(a.fileId,"fileId");
      const [r,m]=await Promise.all([call("/mods/"+id+"/files/"+f,ctx),cfProject(id,ctx,false)]);
      const v=fileView(r.data,distribution(m));if(v.version.id!==String(f)||v.modId!==id)return fail("CurseForge returned a different file");return v;
    }
    case "changelog":return {changelog:await cfChangelog(a.projectId,a.fileId,ctx)};
    case "projects_batch":{
      const requested=ids(a.ids,"ids"),r=await call("/mods",ctx,{modIds:requested});const items=list(r.data).map(m=>modRecord(m,null));
      if(items.some(m=>!requested.includes(Number(m.id))))return fail("Unexpected CurseForge batch item");
      return {items,missing:requested.filter(id=>!items.some(m=>m.id===String(id)))};
    }
    case "files_batch":{
      const requested=ids(a.ids,"ids"),r=await call("/mods/files",ctx,{fileIds:requested});
      const files=list(r.data).map(object);if(files.length>50||files.some(f=>!requested.includes(idNumber(f.id))))return fail("Unexpected CurseForge file batch item");
      const parents=[...new Set(files.map(f=>idNumber(f.modId)))],policies=new Map<number,boolean|null>();
      if(parents.length){const mods=await call("/mods",ctx,{modIds:parents}); for(const raw of list(mods.data)){const m=modRecord(raw,null);policies.set(Number(m.id),distribution(m));}}
      const items=files.map(f=>fileView(f,policies.get(Number(f.modId))??null,policies.has(Number(f.modId))));
      return {items,missing:requested.filter(id=>!items.some(v=>v.version.id===String(id)))};
    }
    case "fingerprints":{
      const gid=await gameId(a,ctx),fingerprints=ids(a.fingerprints,"fingerprints",0);
      const r=object((await call("/fingerprints/"+gid,ctx,{fingerprints})).data);
      const projectMatches=(x:unknown)=>list(x).slice(0,50).map(raw=>{const m=object(raw),f=object(m.file);return {projectId:idNumber(m.id),fileId:idNumber(f.id),fingerprint:idNumber(f.fileFingerprint,"fingerprint",0)};});
      return {isCacheBuilt:r.isCacheBuilt===true,exact:projectMatches(r.exactMatches),partial:projectMatches(r.partialMatches),
        partialCount:list(r.partialMatches).length,exactCount:list(r.exactMatches).length,exactFingerprints:r.exactFingerprints==null?null:idsAllowEmpty(r.exactFingerprints),unmatched:idsAllowEmpty(r.unmatchedFingerprints)};
    }
    default:throw new ProviderError("unsupported","Unknown CurseForge read operation");
  }
}
function idsAllowEmpty(x:unknown){return list(x).slice(0,50).map(y=>idNumber(y,"fingerprint",0));}
