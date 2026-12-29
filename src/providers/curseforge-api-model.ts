import { ProviderError, type Dependency, type ModRecord, type VersionRecord } from "../types.ts";
import { iso, record, repoLink, saysDiscontinued } from "./base.ts";
import { plain } from "../util/text.ts";

export type Obj = Record<string, unknown>;
export const fail = (message: string): never => { throw new ProviderError("bad_response", message); };
export function object(x: unknown): Obj {
  if (!x || typeof x !== "object" || Array.isArray(x)) return fail("CurseForge returned a malformed object");
  return x as Obj;
}
export function list(x: unknown): unknown[] { return Array.isArray(x) ? x : fail("CurseForge returned a malformed list"); }
export function idNumber(x: unknown, label = "id", min = 1): number {
  const n = typeof x === "string" && /^\d+$/.test(x) ? Number(x) : x;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= 0xffffffff ? n : fail("invalid CurseForge " + label);
}
export const clean = (x: unknown, max = 150) => typeof x === "string" ? plain(x, max) : "";
const num = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null;
const flag = (x: unknown) => typeof x === "boolean" ? x : null;
const optList = (x: unknown): unknown[] => x == null ? [] : list(x);
const objList = (x: unknown): Obj[] => optList(x).map(object);
const dt = (x: unknown) => iso(typeof x === "string" ? x : undefined);
export const secureUrl = (x: unknown): string | null => {
  if (typeof x !== "string" || x.length > 4096) return null;
  try { const u = new URL(x); return u.protocol === "https:" && !u.username && !u.password ? u.href : null; } catch { return null; }
};
export const LOADER: Readonly<Record<string, number>> = Object.freeze({ forge:1, cauldron:2, liteloader:3, fabric:4, quilt:5, neoforge:6 });
const loaderNames = Object.fromEntries(Object.entries(LOADER).map(([k,v]) => [v,k]));
const REL: Readonly<Record<number, readonly [Dependency["kind"], string]>> = {
  1:["embedded","EmbeddedLibrary"], 2:["optional","OptionalDependency"], 3:["required","RequiredDependency"],
  4:["optional","Tool (not auto-installed)"], 5:["incompatible","Incompatible"], 6:["embedded","Include"],
};
const unique = <T>(xs:T[]) => [...new Set(xs)];
const asset = (x: Obj) => ({ id:num(x.id), title:clean(x.title,180), url:secureUrl(x.url), thumbnail:secureUrl(x.thumbnailUrl) });
export function modRecord(input: unknown, body: string | null, detail = false): ModRecord {
  const m=object(input), id=idNumber(m.id), gameId=idNumber(m.gameId), name=clean(m.name,300) || fail("CurseForge project has no name");
  const links=object(m.links), url=secureUrl(links.websiteUrl) ?? fail("CurseForge returned no valid project URL");
  const host=new URL(url).hostname;
  if(!/(^|\.)curseforge\.com$/i.test(host)&&!["dev.bukkit.org","www.wowace.com","wowace.com"].includes(host))return fail("CurseForge returned an unrelated project website");
  const categories=objList(m.categories), authors=objList(m.authors), index=objList(m.latestFilesIndexes);
  const ver=unique(index.map(f=>clean(f.gameVersion)).filter(Boolean)), loaders=unique(index.flatMap(f=>loaderNames[Number(f.modLoader)] ?? []));
  const cls=num(m.classId), summary=clean(m.summary,600);
  // Keep the association from one file-index row; never cross-product project-level lists.
  const pairs=new Map<string,{gameVersion:string;loader:string}>();
  for(const f of index){const gameVersion=clean(f.gameVersion),loader=loaderNames[Number(f.modLoader)];if(gameVersion&&loader)pairs.set(JSON.stringify([gameVersion,loader]),{gameVersion,loader});}
  const pairCap=detail?100:20;
  const kind=gameId===432 ? ({4471:"modpack",12:"resource",6552:"resource",17:"map"} as const)[cls as 4471] : undefined;
  return record({provider:"curseforge", id:String(id), game:gameId===432 ? "minecraft" : null, name, url, kind,
    author:clean(authors[0]?.name)||null, summary, body, sourceUrl:repoLink(secureUrl(links.sourceUrl)), tags:unique(categories.map(c=>clean(c.name)).filter(Boolean)),
    downloads:num(m.downloadCount), likes:num(m.thumbsUpCount), createdAt:dt(m.dateCreated), updatedAt:dt(m.dateReleased)??dt(m.dateModified),
    deprecated:saysDiscontinued(summary), gameVersions:ver, loaders,
    extra:{via:"curseforge-core", slug:clean(m.slug,180), gameId,classId:cls, isAvailable:flag(m.isAvailable), allowDistribution:flag(m.allowModDistribution),
      mainFileId:num(m.mainFileId), popularityRank:num(m.gamePopularityRank),
      compatibilityPairs:[...pairs.values()].slice(0,pairCap),compatibilityPairCount:pairs.size,
      ...(detail ? {authors:authors.slice(0,50).map(a=>({id:num(a.id),name:clean(a.name),url:secureUrl(a.url)})), authorCount:authors.length,
        primaryCategoryId:num(m.primaryCategoryId), categories:categories.slice(0,100).map(c=>({id:num(c.id),name:clean(c.name)})),
        logo:m.logo ? asset(object(m.logo)) : null, screenshots:objList(m.screenshots).slice(0,25).map(asset),
        screenshotCount:optList(m.screenshots).length,ratingRaw:num(m.rating),status:num(m.status),
        issueTracker:secureUrl(links.issuesUrl),wiki:secureUrl(links.wikiUrl)} : {})},
  });
}
export function fileView(input: unknown, distribution: boolean | null, projectKnown=true): { version:VersionRecord; modId:number; fingerprint:number|null; relations:{projectId:number;type:number}[]; download:"available"|"restricted"|"unavailable"|"unknown" } {
  const f=object(input), id=idNumber(f.id), modId=idNumber(f.modId);
  const fileName=clean(f.fileName,300)||fail("CurseForge file has no name"), gs=optList(f.gameVersions).map(v=>clean(v,150)).filter(Boolean);
  const relations=objList(f.dependencies).map(d=>({projectId:idNumber(d.modId),type:idNumber(d.relationType)}));
  const unknown=relations.some(r=>!REL[r.type]);
  const url=!projectKnown || distribution===false || f.isAvailable!==true ? null : secureUrl(f.downloadUrl);
  const hashes:Record<string,string>={};
  for(const h of objList(f.hashes)) if(typeof h.value==="string"){
    if(h.algo===1 && /^[0-9a-f]{40}$/i.test(h.value)) hashes.sha1=h.value.toLowerCase();
    if(h.algo===2 && /^[0-9a-f]{32}$/i.test(h.value)) hashes.md5=h.value.toLowerCase();
  }
  return {modId,fingerprint:num(f.fileFingerprint),relations,download:!projectKnown?"unknown":distribution===false?"restricted":f.isAvailable===false?"unavailable":url?"available":"unknown",version:{
    id:String(id),version:clean(f.displayName,250)||fileName,channel:({1:"release",2:"beta",3:"alpha"} as const)[Number(f.releaseType) as 1]??"unknown",
    publishedAt:dt(f.fileDate), downloads:num(f.downloadCount),changelog:null,loaders:unique(gs.map(v=>v.toLowerCase()).filter(v=>Object.hasOwn(LOADER,v))),
    gameVersions:unique(gs.filter(v=>!Object.hasOwn(LOADER,v.toLowerCase())&&!/^(client|server)$/i.test(v))),
    ...(f.dependencies==null||unknown?{unread:true}:{}),
    dependencies:relations.flatMap(r=>{const k=REL[r.type];return k?[{uid:"curseforge:"+r.projectId,name:String(r.projectId),kind:k[0],range:null,note:"CurseForge: "+k[1]}]:[];}),
    files:[{filename:fileName,size:num(f.fileLength),url,hashes,primary:true}],
  }};
}
