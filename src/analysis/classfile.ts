/** Minimal Java class reader: just enough to see which classes and methods a mixin touches. Nothing is loaded or run. */
export interface MixinInfo { name: string; targets: string[]; injections: { kind: string; methods: string[] }[] }
type Val = string | number | Val[] | { type: string; values: Record<string, Val> } | null;
interface Ann { type: string; values: Record<string, Val> }

export function readMixin(b: Buffer): MixinInfo | null {
  if (b.length < 10 || b.readUInt32BE(0) !== 0xcafebabe) return null;
  let p = 8;
  const u1 = (): number => b[p++]!;
  const u2 = (): number => { const v = b.readUInt16BE(p); p += 2; return v; };
  const u4 = (): number => { const v = b.readUInt32BE(p); p += 4; return v; };
  const n = u2();
  const utf: (string | undefined)[] = [], cls: number[] = [], num: number[] = [];
  for (let i = 1; i < n; i++) {
    const t = u1();
    switch (t) {
      case 1: { const l = u2(); utf[i] = b.toString("utf8", p, p + l); p += l; break; }
      case 3: num[i] = b.readInt32BE(p); p += 4; break;
      case 4: p += 4; break;
      case 5: case 6: p += 8; i++; break;
      case 7: cls[i] = u2(); break;
      case 8: case 16: case 19: case 20: p += 2; break;
      case 15: p += 3; break;
      case 9: case 10: case 11: case 12: case 17: case 18: p += 4; break;
      default: return null;
    }
  }
  const val = (depth = 0): Val => {
    if (depth > 8) throw new Error("annotation nesting");
    const tag = String.fromCharCode(u1());
    switch (tag) {
      case "e": { u2(); return utf[u2()] ?? null; }
      case "c": case "s": return utf[u2()] ?? null;
      case "@": return ann(depth + 1);
      case "[": return Array.from({ length: u2() }, () => val(depth + 1));
      default: return num[u2()] ?? null;
    }
  };
  const ann = (depth = 0): Ann => {
    const type = utf[u2()] ?? "";
    const values: Record<string, Val> = {};
    for (let c = u2(); c > 0; c--) { const k = utf[u2()] ?? ""; values[k] = val(depth); }
    return { type, values };
  };
  const attrs = (): Ann[] => {
    const out: Ann[] = [];
    for (let c = u2(); c > 0; c--) {
      const name = utf[u2()], len = u4(), end = p + len;
      if (name === "RuntimeVisibleAnnotations" || name === "RuntimeInvisibleAnnotations") for (let k = u2(); k > 0; k--) out.push(ann());
      p = end;
    }
    return out;
  };
  const strs = (v: Val | undefined): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap((x) => strs(x)) : []);
  try {
    p += 2;
    const self = utf[cls[u2()]!] ?? "";
    p += 2;
    for (let i = u2(); i > 0; i--) p += 2; // interfaces
    for (let f = u2(); f > 0; f--) { p += 6; attrs(); }
    const injections: MixinInfo["injections"] = [];
    for (let m = u2(); m > 0; m--) {
      p += 2;
      const mname = utf[u2()] ?? "";
      p += 2;
      for (const a of attrs()) {
        const kind = /\/(\w+);$/.exec(a.type)?.[1] ?? "";
        if (kind === "Overwrite") injections.push({ kind, methods: [mname] });
        else if (a.values.method !== undefined && /mixin/i.test(a.type)) injections.push({ kind, methods: strs(a.values.method).map((s) => s.replace(/^L[^;]+;/, "").replace(/\(.*/, "")) });
      }
    }
    const mix = attrs().find((a) => a.type === "Lorg/spongepowered/asm/mixin/Mixin;");
    if (!mix) return null;
    const targets = [...strs(mix.values.value).map((s) => s.replace(/^L|;$/g, "")), ...strs(mix.values.targets).map((s) => s.replace(/\./g, "/"))];
    return { name: self, targets, injections };
  } catch { return null; }
}
