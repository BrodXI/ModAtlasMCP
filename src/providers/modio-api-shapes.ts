import { ProviderError, type Dependency, type ModRecord, type VersionRecord } from "../types.ts";
import { plain } from "../util/text.ts";
import { record, repoLink } from "./base.ts";

/** Wire data is unknown. Only fields documented by REST v1 are projected into MCP responses. */
export type Row = Record<string, unknown>;
export const obj = (x: unknown): Row => x !== null && typeof x === "object" && !Array.isArray(x) ? x as Row : {};
export const bad = (message: string): never => { throw new ProviderError("bad_response", "mod.io: " + message); };
export const num = (x: unknown): number | null => typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null;
export const natural = (x: unknown): number | null => Number.isSafeInteger(x) && Number(x) >= 0 ? Number(x) : null;
export const id = (x: unknown): number => natural(x) || bad("invalid resource ID");
export const str = (x: unknown, max = 240): string => typeof x === "string" ? plain(x.slice(0, max * 3), max).trim() : "";
const date = (x: unknown): string | null => { const n = natural(x); return n && n < 253402300800 ? new Date(n * 1000).toISOString() : null; };
export const list = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
const strings = (x: unknown, cap = 40) => list(x).slice(0, cap).map(v => str(v)).filter(Boolean);
const tags = (x: unknown) => list(x).slice(0, 80).map(v => str(typeof v === "string" ? v : obj(v).name)).filter(Boolean);
const modname = (o: Row): string => str(o.name) || bad("resource missing name");
export function external(value: unknown, allowed?: RegExp): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try { const u = new URL(value); if (u.protocol !== "https:" || u.username || u.password || u.port || (allowed && !allowed.test(u.hostname))) return null;
    // Never echo query-bearing asset URLs. They may carry a temporary access capability.
    if (u.search || u.hash) return null;
    return u.href;
  } catch { return null; }
}
export const publicGame = (g: Row): boolean => g.status === 1 && (g.visible === undefined || g.visible === 1) && ((natural(g.api_access_options) ?? 0) & 1) === 1;
export const publicMod = (m: Row): boolean => m.status === 1 && m.visible === 1;
const profile = (x: unknown) => external(x, /^(?:www\.)?mod\.io$/);
const asset = (x: unknown) => external(x, /^(?:[\w-]+\.)*(?:modcdn\.io|mod\.io)$/);
const person = (u: unknown) => {const v=obj(u); return {id:natural(v.id),name:str(v.username) || str(v.display_name_portal) || null};};
export const stats = (x: unknown) => Object.fromEntries(["downloads_today","downloads_total","subscribers_total","ratings_positive","ratings_negative","ratings_total","ratings_weighted_aggregate","popularity_rank_position","popularity_rank_total_mods"].map(k=>[k,num(obj(x)[k])]));
function builds(x: unknown) {
  return list(x).slice(0, 32).map(obj).filter(p => str(p.platform, 48) && natural(p.modfile_live)).map(p => ({ platform:str(p.platform,48), fileId:id(p.modfile_live),source:"mod.io:platforms.modfile_live" }));
}
export function media(x: unknown) {
  const m = obj(x);
  return { images:list(m.images).slice(0,12).map(obj).map(i => ({ url:asset(i.original), thumbnail:asset(i.thumb_320x180) })).filter(i=>i.url || i.thumbnail),
    videos:list(m.youtube).slice(0,6).flatMap(v=>{try{const u=new URL(String(v)); const code=u.hostname==="www.youtube.com"&&u.pathname==="/watch"?u.searchParams.get("v"):u.hostname==="youtu.be"?u.pathname.slice(1):null; return code && /^[a-zA-Z0-9_-]{11}$/.test(code)?["https://www.youtube.com/watch?v="+code]:[];}catch{return [];}}),
    models:list(m.sketchfab).slice(0,6).map(u=>external(u,/^(?:www\.)?sketchfab\.com$/)).filter(Boolean) };
}
export function gameSummary(g: Row) {
  const s=obj(g.stats);
  return {id:id(g.id),name:modname(g),slug:str(g.name_id),url:profile(g.profile_url),summary:str(g.summary,400),
    modCount:num(s.mods_count_total), downloads:num(s.downloads_total), platforms:list(g.platforms).slice(0,20).map(p=>str(obj(p).platform)).filter(Boolean)};
}
function authorEvidence(t: string[], body: string) {
  const topics: [string,RegExp][] = [["fusion",/\bfusion\b/i],["patch",/\bpatch\s*\d+/i],["framework",/\b(BoneLib|MelonLoader|Marrow SDK|LemonLoader)\b/i],["content",/\b(avatar|weapon|map|vehicle|level|code mod|SDK mod)\b/i]];
  const sentences=body.slice(0,5000).split(/(?:\r?\n|(?<=[.!?])\s+)/).slice(0,50);
  return topics.flatMap(([topic,re])=>[...t.filter(x=>re.test(x)).slice(0,2).map(statement=>({topic,statement,source:"author-tag",verified:false})),
    ...sentences.filter(x=>re.test(x)).slice(0,2).map(x=>({topic,statement:x.slice(0,220),source:"author-text",verified:false}))]);
}
export function asMod(m: Row, game: string|null): ModRecord {
  const gid=id(m.game_id), mid=id(m.id), name=modname(m);
  const url=profile(m.profile_url) || bad("missing canonical project profile");
  const s=stats(m.stats), p=person(m.submitted_by), f=obj(m.modfile), b=builds(m.platforms), t=tags(m.tags);
  const body=str(m.description_plaintext ?? m.description,8000), summary=str(m.summary,600);
  const votes=s.ratings_positive!==null && s.ratings_negative!==null ? s.ratings_positive+s.ratings_negative : null;
  return record({provider:"modio",id:gid+"/"+mid,game,name,author:p.name,summary,body:body||null,url,sourceUrl:repoLink(str(m.homepage_url,512))??repoLink(body),
    tags:t,downloads:s.downloads_total,likes:s.ratings_positive,rating:votes!==null && votes>=5 ? s.ratings_positive!/votes : null,
    createdAt:date(m.date_live)||date(m.date_added),updatedAt:date(m.date_updated)||date(f.date_added),latestVersion:str(f.version)||null,
    nsfw:((num(m.maturity_option)??0)&8)!==0,size:num(f.filesize),
    extra:{source:"mod.io",nameId:str(m.name_id),submittedBy:p,platforms:b.map(x=>x.platform),platformBuilds:b,
      compatibilityEvidence:authorEvidence(t,summary+"\n"+body),stats:s,latestFileId:natural(f.id),logo:asset(obj(m.logo).thumb_320x180),media:media(m.media)}});
}
export function fileSummary(f: Row) {
  return {id:id(f.id),modId:id(f.mod_id),version:str(f.version)||null,filename:str(f.filename)||null,size:num(f.filesize),added:date(f.date_added),
    updated:date(f.date_updated),md5:typeof obj(f.filehash).md5==="string" && /^[\da-f]{32}$/i.test(String(obj(f.filehash).md5)) ? String(obj(f.filehash).md5).toLowerCase() : null,
    changelog:str(f.changelog,1600)||null,scanStatus:natural(f.virus_status),scanResult:natural(f.virus_positive),
    platforms:list(f.platforms).slice(0,24).map(obj).filter(p=>str(p.platform)).map(p=>({platform:str(p.platform,48),status:({0:"pending",1:"approved",2:"denied",3:"targeted"} as Record<number,string>)[natural(p.status)??-1]??"unknown"})),
    // A returned link can expire or require account ownership. It is never stored or emitted.
    providerReturnedDownload:typeof obj(f.download).binary_url==="string" && !!obj(f.download).binary_url, downloadExpiry:date(obj(f.download).date_expires)};
}
export function asVersion(f: Row,deps:Dependency[],unread:boolean): VersionRecord {
  const v=fileSummary(f);
  return {id:String(v.id),version:v.version??String(v.id),publishedAt:v.added,channel:"unknown",gameVersions:[],loaders:[],downloads:null,
    changelog:v.changelog,dependencies:deps,unread,files:v.filename?[{filename:v.filename,url:null,size:v.size,hashes:v.md5?{md5:v.md5}:{},primary:true}]:[]};
}
export function dependency(d: Row, game: number): Dependency {
  const mid=id(d.id), gid=id(d.game_id);
  if(gid!==game) bad("dependency game mismatch");
  return {uid:"modio:"+gid+"/"+mid,name:modname(d),kind:"required",range:null,note:"Declared project dependency; mod.io does not distinguish soft dependencies or declare a version range."};
}
export function facet(view:string, r:Row): unknown {
  switch(view) {
    case "tags": return {name:modname(r),type:str(r.type,48),options:strings(r.tags,100),optionsTruncated:list(r.tags).length>100};
    case "modTags":return {name:modname(r),added:date(r.date_added)};
    case "comments":return {id:id(r.id),author:person(r.submitted_by??r.user),text:str(r.content,700),added:date(r.date_added),replyId:natural(r.reply_id)};
    case "events":return {id:id(r.id),type:str(r.event_type,80),modId:natural(r.mod_id),added:date(r.date_added)};
    case "metadata":return {key:str(r.metakey,80),value:str(r.metavalue,350)};
    case "team":return {user:person(r.user),position:str(r.position,160)};
    case "collections":return {id:id(r.id),name:modname(r),url:profile(r.profile_url),summary:str(r.summary,350),updated:date(r.date_updated)};
    case "dependants":return {id:id(r.id??r.mod_id),name:str(r.name)||null,url:profile(r.profile_url)};
    default: return bad("unknown projection");
  }
}
