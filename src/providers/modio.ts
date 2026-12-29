import { ProviderError, type ModRecord } from "../types.ts";
import type { GameDef } from "../games.ts";
import { getJson, qs } from "../util/http.ts";
import type { Ctx, Provider } from "./base.ts";
import { makeModioApi, fallbackCause, globalModioDenied, ModioCatalogDenied, type ModioOptions } from "./modio-api.ts";
import { asMod, id, str } from "./modio-api-shapes.ts";
import { authScope, getModioAuth, modioApiOrigin } from "./modio-auth.ts";
import { keylessModioGet, keylessModioSearch, keylessModioVersions, rememberPublicModio, forgetPublicModio } from "./modio-keyless.ts";

type Auth=NonNullable<ReturnType<typeof getModioAuth>>;
const apiFor=(auth:Auth)=>makeModioApi(async (path,params,ctx,platform)=>{
  const headers:Record<string,string>={};
  if(auth.kind==="bearer")headers.authorization="Bearer "+auth.value;
  if(platform)headers["X-Modio-Platform"]=platform;
  const url=modioApiOrigin()+"/v1"+path+"?"+qs({...params,...(auth.kind==="apiKey"?{api_key:auth.value}:{})});
  try {
    // Transport separately scopes private in-memory entries and rejects cross-origin redirects.
    return await getJson<unknown>(url,{headers,vary:authScope(auth)+"|"+(platform??"default"),private:true,ttl:60_000,
      retries:1,timeout:7_000,maxBytes:3_000_000,...ctx});
  } catch(e) {
    if(e instanceof ProviderError)throw new (globalModioDenied(e.status,path)?ModioCatalogDenied:ProviderError)(e.kind,"mod.io "+e.kind+(e.status?" (HTTP "+e.status+")":""),e.status);
    throw new ProviderError("down","mod.io request did not complete");
  }
});
function split(idOrUid:string):[number,number] {
  const m=/^(?:modio:)?([1-9]\d*)\/([1-9]\d*)$/.exec(idOrUid);
  if(!m)throw new ProviderError("not_found","Expected mod.io game/mod numeric IDs");
  return [id(Number(m[1])),id(Number(m[2]))];
}
async function gameRow(api:ReturnType<typeof apiFor>,g:GameDef,ctx:Ctx) {
  const key=g.ids.modio;
  if(!key)throw new ProviderError("unsupported","Game has no mod.io identifier");
  const game=await api.resolve(key,ctx);
  if(!game)throw new ProviderError("not_found","No public mod.io game matched that identifier");
  return game;
}
function remember(records:ModRecord[]){rememberPublicModio(records.map(r=>({...r,extra:{...r.extra,modioPublic:true}})));}
function annotate(rs:ModRecord[],issue:string):ModRecord[]{return rs.map(r=>({...r,extra:{...r.extra,discoveryCoverage:"stale",discoveryNote:issue+"; "+(r.extra.discoveryNote??"Only locally indexed public projects are searched.")}}))}
const unavailable=()=>new ProviderError("auth","mod.io live discovery needs a read API key or access token; configure the official app origin with the credential.");
const active=(ctx:Ctx)=>{if(ctx.signal?.aborted)throw new ProviderError("cancelled","mod.io request cancelled");};
export async function discoverModioGame(name:string,ctx:Ctx):Promise<{id:string;name:string}|null>{
  active(ctx);const auth=getModioAuth();if(!auth)return null;
  const g=await apiFor(auth).resolve(name,ctx);
  return g?{id:String(id(g.id)),name:str(g.name)}:null;
}
export async function modioInspect(options:ModioOptions,ctx:Ctx){
  active(ctx);const auth=getModioAuth();if(!auth)throw unavailable();
  return apiFor(auth).inspect(options,ctx);
}
export const modio:Provider={
  id:"modio",label:"mod.io",auth:"optional",credential:"modio",
  coverage:"Live catalog and game-specific reads require authorized mod.io access. Without it, only previously indexed public projects are searchable; file and compatibility claims need provider evidence.",
  async search(q,game,ctx){active(ctx);
    try{const auth=getModioAuth();if(!auth)throw unavailable();const api=apiFor(auth),g=await gameRow(api,game,ctx);const records=await api.search(q,g,game.key,ctx);
      if(auth.kind==="apiKey")remember(records);return records;
    }catch(e){const why=fallbackCause(e,ctx);if(!why)throw e;try{const rows=keylessModioSearch(q,game);if(rows.length)return annotate(rows,why)}catch(f){if(f instanceof ProviderError && f.kind==="unsupported")throw f;}throw new ProviderError((e as ProviderError).kind,why+"; no matching public snapshot. Catalog not searched.",(e as ProviderError).status);}
  },
  async get(key,ctx){active(ctx);
    try {
      const auth=getModioAuth();if(!auth)throw unavailable();const api=apiFor(auth);
      if(/^https:\/\//.test(key)){
        let u:URL;try{u=new URL(key)}catch{throw new ProviderError("not_found","Invalid mod.io profile URL")}
        const m=/^\/g\/([a-z0-9_-]+)\/m\/([a-z0-9_-]+)\/?$/i.exec(u.pathname);
        if(u.origin!=="https://mod.io"||!m||u.username||u.password||u.hash||u.search)throw new ProviderError("not_found","Expected a public mod.io project URL");
        const g=await api.resolve(m[1]!,ctx);if(!g)throw new ProviderError("not_found","Public game slug not found");
        const r=await api.lookupSlug(id(g.id),m[2]!,ctx);
        if(!r)throw new ProviderError("not_found","Public mod slug not found");
        const mod=asMod(r,str(g.name_id));if(auth.kind==="apiKey")remember([mod]);return mod;
      }
      const [gid,mid]=split(key),g=await api.getGame(gid,ctx),m=await api.getProject(gid,mid,ctx);
      const mod=asMod(m,str(g.name_id));if(auth.kind==="apiKey")remember([mod]);return mod;
    }catch(e){if(e instanceof ProviderError && (e.status===404 || e.status===410 || e.kind==="not_found"))forgetPublicModio(key);const why=fallbackCause(e,ctx);if(!why)throw e;try{return annotate([keylessModioGet(key)],why)[0]!}catch{throw new ProviderError((e as ProviderError).kind,why+"; no matching public snapshot.",(e as ProviderError).status)};}
  },
  async versions(key,ctx){active(ctx);const auth=getModioAuth();if(!auth)return keylessModioVersions(key);
    const [gid,mid]=split(key);return apiFor(auth).versions(gid,mid,ctx);
  },
  async changelog(key,ctx){active(ctx);const auth=getModioAuth();if(!auth)throw unavailable();
    const [gid,mid]=split(key);
    const r=await apiFor(auth).inspect({view:"files",gameId:gid,modId:mid,limit:10},ctx);
    return Array.isArray(r.data)?r.data.map(v=>{const f=v as {version:string|null,id:number,changelog:string|null};return f.changelog?"## "+(f.version??f.id)+"\n"+f.changelog:null}).filter(Boolean).join("\n\n")||null:null;
  }
};
