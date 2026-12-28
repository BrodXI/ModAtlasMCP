import { inflateRawSync } from "node:zlib";
import { open } from "node:fs/promises";
import { ProviderError } from "../types.ts";
import { rawFetch, readCapped } from "../util/http.ts";

export interface ZipEntry { name: string; size: number; csize: number; method: number; offset: number }
export interface Zip { entries: ZipEntry[]; read(name: string | ZipEntry, max?: number): Promise<Buffer>; bytesRead(): number; close(): Promise<void> }
type Reader = (from: number, len: number) => Promise<Buffer>;

/** Parses the central directory only. Entry contents are read on request and inflated with a hard size cap. */
async function openZip(size: number, readAt: Reader, bytes: () => number, close: () => Promise<void>): Promise<Zip> {
  const tailLen = Math.min(size, 65_557);
  const tail = await readAt(size - tailLen, tailLen);
  let e = tail.length - 22;
  while (e >= 0 && tail.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new ProviderError("bad_response", "not a ZIP archive");
  const cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
  if (cdOff === 0xffffffff || cdSize > 64e6 || cdOff + cdSize > size) throw new ProviderError("bad_response", "unsupported or damaged ZIP directory");
  const start = size - tailLen;
  const cd = cdOff >= start ? tail.subarray(cdOff - start, cdOff - start + cdSize) : await readAt(cdOff, cdSize);
  const entries: ZipEntry[] = [];
  for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50; ) {
    const n = cd.readUInt16LE(p + 28), x = cd.readUInt16LE(p + 30), c = cd.readUInt16LE(p + 32);
    const name = cd.toString("utf8", p + 46, p + 46 + n).replace(/\\/g, "/");
    if (!name.endsWith("/")) entries.push({ name, method: cd.readUInt16LE(p + 10), csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), offset: cd.readUInt32LE(p + 42) });
    p += 46 + n + x + c;
  }
  return {
    entries, bytesRead: bytes, close,
    async read(which, max = 16e6) {
      const en = typeof which === "string" ? entries.find((z) => z.name === which) : which;
      if (!en) throw new ProviderError("not_found", `${String(which)} is not in the archive`);
      if (en.size > max || en.csize > max) throw new ProviderError("bad_response", `${en.name} is larger than the ${Math.round(max / 1e6)} MB inspection limit`);
      // Local header length is unknown until read; 512 spare bytes nearly always avoids a second request.
      const h = await readAt(en.offset, Math.min(size - en.offset, 30 + en.name.length + 512 + en.csize));
      if (h.readUInt32LE(0) !== 0x04034b50) throw new ProviderError("bad_response", "damaged ZIP entry");
      const from = 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
      const raw = from + en.csize <= h.length ? h.subarray(from, from + en.csize) : await readAt(en.offset + from, en.csize);
      if (en.method === 0) return Buffer.from(raw);
      if (en.method !== 8) throw new ProviderError("unsupported", `compression method ${en.method}`);
      try { return inflateRawSync(raw, { maxOutputLength: Math.max(1, en.size) }); }
      catch (err) { throw new ProviderError("bad_response", `${en.name} does not unpack to its declared size (${(err as Error).message})`); }
    },
  };
}
export async function openZipFile(path: string): Promise<Zip> {
  const f = await open(path, "r");
  let n = 0;
  try {
    return await openZip((await f.stat()).size, async (o, l) => { const b = Buffer.alloc(l); const r = await f.read(b, 0, l, o); n += r.bytesRead; return b.subarray(0, r.bytesRead); }, () => n, () => f.close());
  } catch (e) { await f.close(); throw e; }
}
export async function openZipBuffer(b: Buffer): Promise<Zip> {
  return openZip(b.length, async (o, l) => b.subarray(o, o + l), () => b.length, async () => undefined);
}
/** Hosts archives may be fetched from: the providers' own download servers and nothing else. */
const DOWNLOAD_HOSTS = /^(cdn\.modrinth\.com|(www\.)?thunderstore\.io|[a-z]+\.thunderstore\.io|(edge|mediafilez)\.forgecdn\.net|github\.com|(objects|release-assets)\.githubusercontent\.com|gitlab\.com|gamebanana\.com|files\.gamebanana\.com|api\.modworkshop\.net|storage\.modworkshop\.net)$/;
export function allowedDownload(url: string): boolean {
  try { const u = new URL(url); return u.protocol === "https:" && DOWNLOAD_HOSTS.test(u.hostname); } catch { return false; }
}
/** Opens an archive over HTTP range requests, so inspecting a 60 MB mod costs a few hundred KB. */
export async function openZipUrl(url: string, signal?: AbortSignal, maxFull = 80e6): Promise<Zip> {
  if (!allowedDownload(url)) throw new ProviderError("unsupported", "refusing to download from a host that is not a known mod provider");
  let n = 0;
  const o = { ttl: 0, timeout: 30_000, ...(signal ? { signal } : {}) };
  // Some CDNs reject "last N bytes" ranges, so ask for one byte first to learn the size and final location.
  const first = await rawFetch(url, { ...o, headers: { range: "bytes=0-0", "accept-encoding": "identity" } });
  if (!allowedDownload(first.url || url)) { await first.body?.cancel(); throw new ProviderError("unsupported", "download redirected to an unknown host"); }
  const total = /bytes \d+-\d+\/(\d+)/.exec(first.headers.get("content-range") ?? "")?.[1];
  if (first.status !== 206 || !total) return openZipBuffer(Buffer.from(await readCapped(first, maxFull)));
  await first.body?.cancel();
  const size = Number(total);
  const direct = first.url || url;
  // Classes a mod patches with sit next to each other in the archive, so whole blocks are fetched and reused.
  const BLOCK = size < 1.5e6 ? size : 512 * 1024;
  const blocks = new Map<number, Promise<Buffer>>();
  const block = (i: number, count: number): Promise<Buffer> => {
    const p = (async () => {
      const from = i * BLOCK, to = Math.min(size, (i + count) * BLOCK) - 1;
      const r = await rawFetch(direct, { ...o, headers: { range: `bytes=${from}-${to}`, "accept-encoding": "identity" } });
      if (r.status !== 206) { await r.body?.cancel(); throw new ProviderError("bad_response", "server stopped honouring range requests"); }
      const b = Buffer.from(await readCapped(r, to - from + 1024));
      n += b.length;
      return b;
    })();
    for (let k = 0; k < count; k++) blocks.set(i + k, p.then((b) => b.subarray(k * BLOCK, (k + 1) * BLOCK)));
    for (const v of blocks.values()) v.catch(() => undefined);
    return p;
  };
  return openZip(size, async (from, len) => {
    const a = Math.floor(from / BLOCK), z = Math.floor((from + len - 1) / BLOCK);
    for (let i = a; i <= z; i++) if (!blocks.has(i)) { let c = 1; while (i + c <= z && !blocks.has(i + c)) c++; void block(i, c); i += c - 1; }
    const parts = await Promise.all(Array.from({ length: z - a + 1 }, (_, k) => blocks.get(a + k)!));
    return Buffer.concat(parts).subarray(from - a * BLOCK, from - a * BLOCK + len);
  }, () => n, async () => blocks.clear());
}
