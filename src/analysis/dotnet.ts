/**
 * Reads .NET assembly metadata (ECMA-335) straight from the file bytes.
 * Used to list BepInEx/MelonLoader plugin ids, their declared dependencies and Harmony patch targets.
 * The assembly is never loaded, so nothing in it can run.
 */
export interface HarmonyTarget { type: string; method: string | null }
export interface AssemblyInfo {
  name: string; version: string; references: string[];
  plugins: { guid: string; name: string; version: string }[];
  dependencies: { guid: string; soft: boolean; version: string | null }[];
  incompatibilities: string[]; processes: string[];
  melon: { name: string; version: string; author: string } | null;
  harmony: HarmonyTarget[]; usesNetcode: boolean;
}
// Column kinds: 2/4 fixed bytes, S string, G guid, B blob, tN index into table N, cX coded index.
const CODED: Record<string, [number, number[]]> = {
  cTypeDefOrRef: [2, [2, 1, 27]], cHasConstant: [2, [4, 8, 23]], cHasCustomAttribute: [5, [6, 4, 1, 2, 8, 9, 10, 0, 14, 23, 20, 17, 26, 27, 32, 35, 38, 39, 40, 42, 44, 43]],
  cHasFieldMarshal: [1, [4, 8]], cHasDeclSecurity: [2, [2, 6, 32]], cMemberRefParent: [3, [2, 1, 26, 6, 27]], cHasSemantics: [1, [20, 23]], cMethodDefOrRef: [1, [6, 10]],
  cMemberForwarded: [1, [4, 6]], cImplementation: [2, [38, 35, 39]], cCustomAttributeType: [3, [-1, -1, 6, 10, -1]], cResolutionScope: [2, [0, 26, 35, 1]], cTypeOrMethodDef: [1, [2, 6]],
};
const T: Record<number, string> = {
  0: "2 S G G G", 1: "cResolutionScope S S", 2: "4 S S cTypeDefOrRef t4 t6", 3: "t4", 4: "2 S B", 5: "t6", 6: "4 2 2 S B t8", 7: "t8", 8: "2 2 S", 9: "t2 cTypeDefOrRef", 10: "cMemberRefParent S B", 11: "2 cHasConstant B",
  12: "cHasCustomAttribute cCustomAttributeType B", 13: "cHasFieldMarshal B", 14: "2 cHasDeclSecurity B", 15: "2 4 t2", 16: "4 t4", 17: "B", 18: "t2 t20", 19: "t20", 20: "2 S cTypeDefOrRef", 21: "t2 t23", 22: "t23", 23: "2 S B", 24: "2 t6 cHasSemantics",
  25: "t2 cMethodDefOrRef cMethodDefOrRef", 26: "S", 27: "B", 28: "2 cMemberForwarded S t26", 29: "4 t4", 30: "4 4", 31: "4", 32: "4 2 2 2 2 4 B S S", 33: "4", 34: "4 4 4", 35: "2 2 2 2 4 B S S B", 36: "4 t35", 37: "4 4 4 t35", 38: "4 S B", 39: "4 4 S S cImplementation", 40: "4 4 S cImplementation", 41: "t2 t2", 42: "2 2 cTypeOrMethodDef S", 43: "cMethodDefOrRef B", 44: "t42 cTypeDefOrRef",
};

export function readAssembly(b: Buffer): AssemblyInfo | null {
  try { return parse(b); } catch { return null; }
}
function parse(b: Buffer): AssemblyInfo | null {
  if (b.length < 256 || b.readUInt16LE(0) !== 0x5a4d) return null;
  const pe = b.readUInt32LE(0x3c);
  if (b.readUInt32LE(pe) !== 0x4550) return null;
  const nsec = b.readUInt16LE(pe + 6), optSize = b.readUInt16LE(pe + 20), opt = pe + 24;
  const dirs = opt + (b.readUInt16LE(opt) === 0x20b ? 112 : 96);
  const clr = b.readUInt32LE(dirs + 14 * 8);
  if (!clr) return null; // native DLL
  const off = (rva: number): number => {
    for (let i = 0; i < nsec; i++) {
      const s = opt + optSize + i * 40, va = b.readUInt32LE(s + 12), sz = Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16));
      if (rva >= va && rva < va + sz) return rva - va + b.readUInt32LE(s + 20);
    }
    throw new Error("rva");
  };
  const md = off(b.readUInt32LE(off(clr) + 8));
  if (b.readUInt32LE(md) !== 0x424a5342) return null;
  let p = md + 16 + b.readUInt32LE(md + 12);
  const nstreams = b.readUInt16LE(p + 2);
  p += 4;
  const st: Record<string, number> = {};
  for (let i = 0; i < nstreams; i++) {
    const o = b.readUInt32LE(p);
    let e = p + 8;
    while (b[e]) e++;
    st[b.toString("latin1", p + 8, e)] = md + o;
    p = p + 8 + ((e - (p + 8) + 4) & ~3);
  }
  const tb = st["#~"] ?? st["#-"], strs = st["#Strings"]!, blobs = st["#Blob"]!;
  if (tb === undefined) return null;
  const heap = b[tb + 6]!;
  const valid = b.readBigUInt64LE(tb + 8);
  p = tb + 24;
  const rows: number[] = new Array<number>(64).fill(0);
  for (let i = 0; i < 64; i++) if ((valid >> BigInt(i)) & 1n) { rows[i] = b.readUInt32LE(p); p += 4; }
  const width = (c: string): number => {
    if (c === "2" || c === "4") return Number(c);
    if (c === "S") return heap & 1 ? 4 : 2;
    if (c === "G") return heap & 2 ? 4 : 2;
    if (c === "B") return heap & 4 ? 4 : 2;
    if (c[0] === "t") return rows[Number(c.slice(1))]! > 0xffff ? 4 : 2;
    const [bits, tabs] = CODED[c]!;
    return Math.max(...tabs.map((t) => (t < 0 ? 0 : rows[t]!))) >= 1 << (16 - bits) ? 4 : 2;
  };
  const at: Record<number, { base: number; size: number; cols: [number, number][] }> = {};
  for (let i = 0; i < 64; i++) {
    if (!rows[i]) continue;
    const def = T[i];
    if (!def) throw new Error("unknown table");
    let size = 0;
    const cols = def.split(" ").map((c): [number, number] => { const w = width(c), o = size; size += w; return [o, w]; });
    at[i] = { base: p, size, cols };
    p += size * rows[i]!;
  }
  const cell = (t: number, r: number, c: number): number => {
    const a = at[t]!, [o, w] = a.cols[c]!, q = a.base + (r - 1) * a.size + o;
    return w === 2 ? b.readUInt16LE(q) : b.readUInt32LE(q);
  };
  const str = (i: number): string => { let e = strs + i; while (b[e]) e++; return b.toString("utf8", strs + i, e); };
  const comp = (q: number): [number, number] => {
    const x = b[q]!;
    if (!(x & 0x80)) return [x, q + 1];
    if (!(x & 0x40)) return [((x & 0x3f) << 8) | b[q + 1]!, q + 2];
    return [((x & 0x1f) << 24) | (b[q + 1]! << 16) | (b[q + 2]! << 8) | b[q + 3]!, q + 4];
  };
  const blob = (i: number): Buffer => { const [l, q] = comp(blobs + i); return b.subarray(q, q + l); };
  const decode = (coded: number, kind: string): [number, number] => { const [bits, tabs] = CODED[kind]!; return [tabs[coded & ((1 << bits) - 1)]!, coded >>> bits]; };
  const typeName = (t: number, r: number): string => {
    if (!r || (t !== 1 && t !== 2)) return "";
    const ns = str(cell(t, r, 2)), n = str(cell(t, r, 1));
    return ns ? `${ns}.${n}` : n;
  };
  const owner = (methodRow: number): number => { // MethodDef -> declaring TypeDef
    for (let r = rows[2]!; r >= 1; r--) if (cell(2, r, 5) <= methodRow) return r;
    return 0;
  };
  const out: AssemblyInfo = { name: rows[32] ? str(cell(32, 1, 7)) : "", version: rows[32] ? [1, 2, 3, 4].map((c) => cell(32, 1, c)).join(".") : "", references: [], plugins: [], dependencies: [], incompatibilities: [], processes: [], melon: null, harmony: [], usesNetcode: false };
  for (let r = 1; r <= rows[35]!; r++) out.references.push(str(cell(35, r, 6)));
  out.usesNetcode = out.references.some((r) => /^(Unity\.Netcode|Mirror|FishNet|PhotonUnityNetworking|Photon|LabFusion)/i.test(r));

  /** Decodes a custom attribute's constructor arguments from the constructor signature. */
  const args = (sig: Buffer, val: Buffer): (string | number | null)[] => {
    let s = 1;
    const rd = (): number => { const x = sig[s]!; if (!(x & 0x80)) { s++; return x; } if (!(x & 0x40)) { s += 2; return ((x & 0x3f) << 8) | sig[s - 1]!; } s += 4; return 0; };
    const count = rd();
    rd(); // return type (void)
    let q = 2;
    const ser = (): string | null => {
      if (val[q] === 0xff) { q++; return null; }
      const x = val[q]!;
      let l: number;
      if (!(x & 0x80)) { l = x; q++; } else if (!(x & 0x40)) { l = ((x & 0x3f) << 8) | val[q + 1]!; q += 2; } else { l = val.readUInt32BE(q) & 0x1fffffff; q += 4; }
      const v = val.toString("utf8", q, q + l);
      q += l;
      return v;
    };
    const one = (et: number): string | number | null => {
      if (et === 0x0e || et === 0x12) return ser();
      if (et === 0x02 || et === 0x04 || et === 0x05) return val[q++]!;
      if (et === 0x03 || et === 0x06 || et === 0x07) { q += 2; return val.readUInt16LE(q - 2); }
      if (et === 0x0a || et === 0x0b || et === 0x0d) { q += 8; return 0; }
      if (et === 0x11 || et === 0x08 || et === 0x09 || et === 0x0c) { q += 4; return val.readInt32LE(q - 4); } // enums are int32 here
      throw new Error("arg type");
    };
    const res: (string | number | null)[] = [];
    for (let i = 0; i < count; i++) {
      let et = rd();
      if (et === 0x1d) {
        et = rd();
        if (et === 0x11 || et === 0x12) rd();
        const l = val.readInt32LE(q);
        q += 4;
        for (let k = 0; k < l && k < 64; k++) { const v = one(et); if (et === 0x0e) res.push(v); }
        continue;
      }
      if (et === 0x11 || et === 0x12) rd();
      const v = one(et);
      // Type arguments are "Full.Name, Assembly"; keep a marker so they are not confused with strings.
      res.push(et === 0x12 && typeof v === "string" ? `typeof:${v.split(",")[0]}` : v);
    }
    return res;
  };
  const methodPatches: [number, string | null, string | null][] = [];
  const typePatch = new Map<number, { type: string | null; method: string | null }>();
  for (let r = 1; r <= (rows[12] ?? 0); r++) {
    const [ct, cr] = decode(cell(12, r, 1), "cCustomAttributeType");
    if (!cr || (ct !== 10 && ct !== 6)) continue;
    let tn: string, sig: Buffer;
    if (ct === 10) {
      const [pt, pr] = decode(cell(10, cr, 0), "cMemberRefParent");
      tn = typeName(pt, pr);
      sig = blob(cell(10, cr, 2));
    } else { tn = typeName(2, owner(cr)); sig = blob(cell(6, cr, 4)); }
    if (!/BepIn|Harmony|Melon/.test(tn)) continue;
    let a: (string | number | null)[];
    try { a = args(sig, blob(cell(12, r, 2))); } catch { continue; }
    const s = (i: number): string => String(a[i] ?? "").replace(/^typeof:/, "");
    const [ot, or] = decode(cell(12, r, 0), "cHasCustomAttribute");
    if (/\.BepInPlugin$/.test(tn)) out.plugins.push({ guid: s(0), name: s(1), version: s(2) });
    else if (/\.BepInDependency$/.test(tn)) out.dependencies.push({ guid: s(0), soft: a[1] === 2, version: typeof a[1] === "string" ? a[1] : null });
    else if (/\.BepInIncompatibility$/.test(tn)) out.incompatibilities.push(s(0));
    else if (/\.BepInProcess$/.test(tn)) out.processes.push(s(0));
    else if (/\.Melon(Mod)?Info(Attribute)?$/.test(tn)) out.melon = { name: s(1), version: s(2), author: s(3) };
    else if (/\.HarmonyPatch$/.test(tn)) {
      const type = a.find((x): x is string => typeof x === "string" && x.startsWith("typeof:"))?.slice(7) ?? null;
      const method = a.find((x): x is string => typeof x === "string" && !x.startsWith("typeof:")) ?? null;
      if (ot === 2) { const old = typePatch.get(or); typePatch.set(or, { type: type ?? old?.type ?? null, method: method ?? old?.method ?? null }); }
      else if (ot === 6) methodPatches.push([or, type, method]);
    }
  }
  const seen = new Set<string>();
  const add = (type: string | null, method: string | null): void => { if (type && !seen.has(`${type}|${method}`)) { seen.add(`${type}|${method}`); out.harmony.push({ type, method }); } };
  const refined = new Set<number>();
  for (const [m, t, n] of methodPatches) { const o = owner(m), base = typePatch.get(o); refined.add(o); add(t ?? base?.type ?? null, n ?? base?.method ?? null); }
  for (const [o, v] of typePatch) if (!refined.has(o) || v.method) add(v.type, v.method);
  return out;
}
