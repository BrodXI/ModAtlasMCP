import { plain } from "../util/text.ts";

export interface Suspect { mod: string; score: number; evidence: string[] }
export interface CrashReport {
  kind: string; summary: string;
  exception: string | null;
  /** Problems the loader itself spelled out. These are facts from the log, not guesses. */
  stated: string[];
  suspects: Suspect[];
  environment: Record<string, string>;
  errors: string[];
  advice: string[];
}
/** Personal details that logs routinely contain and nobody needs to share. */
export function redact(s: string): string {
  return s.replace(/([A-Z]:\\+Users\\+|\/home\/|\/Users\/)[^\\/\s"':]+/gi, "$1<user>").replace(/\b\d{17}\b/g, "<steamid>").replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b(?!\s*\|)/g, (m) => (/^(127|0)\./.test(m) ? m : "<ip>")).replace(/(--(?:accessToken|session|uuid|username)[ ,=]+)\S+/gi, "$1<redacted>").replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "<email>").replace(/\b(token|password|api[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"',]+/gi, "$1$2<redacted>");
}
const ENGINE = /^(java|javax|jdk|sun|com\.mojang|net\.minecraft|net\.fabricmc|net\.minecraftforge|net\.neoforged|cpw\.mods|org\.spongepowered|org\.lwjgl|com\.google|it\.unimi|io\.netty|org\.apache|kotlin|System|UnityEngine|Unity|BepInEx|HarmonyLib|MonoMod|Mono|TMPro|MelonLoader|Il2Cpp|Steamworks|oshi)\b/;

export function diagnose(raw: string, installed: readonly { name: string; id: string | null }[] = []): CrashReport {
  const s = redact(raw.length > 8e6 ? raw.slice(0, 2e6) + "\n...\n" + raw.slice(-6e6) : raw).replace(/\r\n/g, "\n").replace(/\u001b\[[\d;]*m/g, "");
  const r: CrashReport = { kind: "unknown", summary: "", exception: null, stated: [], suspects: [], environment: {}, errors: [], advice: [] };
  const sus = new Map<string, Suspect>();
  const blame = (mod: string, n: number, why: string): void => {
    const m = plain(mod, 80).trim();
    if (!m || /^(minecraft|java|fabricloader|forge|neoforge|mixinextras|bepinex|unknown)$/i.test(m)) return;
    const k = m.toLowerCase().replace(/[^a-z0-9]/g, "");
    const e = sus.get(k) ?? { mod: m, score: 0, evidence: [] };
    e.score += n;
    if (e.evidence.length < 5 && !e.evidence.includes(why)) e.evidence.push(why);
    sus.set(k, e);
  };
  const env = (k: string, re: RegExp): void => { const m = re.exec(s); if (m) r.environment[k] = m[1]!.trim(); };

  if (/---- Minecraft Crash Report ----/.test(s)) r.kind = "minecraft crash report";
  else if (/Incompatible mods? (set )?found|Some of your mods are incompatible|Mod resolution (failed|encountered)|FormattedException.*mods/i.test(s)) r.kind = "fabric mod resolution failure";
  else if (/\[(Info|Warning|Error|Fatal|Message)\s*:\s*[^\]]+\]/.test(s) && /BepInEx/i.test(s)) r.kind = "bepinex log";
  else if (/MelonLoader v?\d/i.test(s)) r.kind = "melonloader log";
  else if (/ERROR\s*:\s*(General|Lua|Mod)|se\.krka\.kahlua|zombie\./.test(s)) r.kind = "project zomboid log";
  else if (/Crash Logger|Buffout 4|EXCEPTION_ACCESS_VIOLATION/i.test(s)) r.kind = "bethesda crash log";
  else if (/\[(Server|Render) thread\/|Loading Minecraft/.test(s)) r.kind = "minecraft log";

  env("minecraft", /Minecraft Version(?: ID)?: ([\d.\w-]+)/); env("minecraft", /Loading Minecraft ([\d.\w-]+) with/);
  env("loader", /Loading Minecraft [\d.\w-]+ with ([^\n]+)/); env("java", /Java Version: ([^,\n]+)/); env("bepinex", /BepInEx (\d[\d.]+)/); env("melonloader", /MelonLoader v?(\d[\d.]+)/); env("unity", /(?:Running under )?Unity v?(\d[\w.]+)/); env("game", /Game: ([^\n]+)/);

  // Fabric spells out exactly what is wrong.
  for (const m of s.matchAll(/^\s*- (?:Mod|Install|Replace|Remove) ([^\n]+)$/gm)) { const l = m[0].trim().slice(2); if (r.stated.length < 40 && !/\b(recommends|suggests)\b/.test(l) && !r.stated.includes(l)) r.stated.push(l); }
  for (const l of r.stated) {
    const m = /^Mod '([^']+)' \(([^)]+)\)[^\n]*?(requires|depends|recommends|is incompatible with|breaks|conflicts)/.exec(l);
    if (m && m[3] !== "recommends") blame(m[1]!, 10, l.slice(0, 200));
  }
  for (const m of s.matchAll(/Mod ID: '([^']+)', Requested by: '([^']+)', Expected range: '([^']+)', Actual version: '([^']+)'/g)) { r.stated.push(`${m[2]} needs ${m[1]} ${m[3]}; found ${m[4]}`); blame(m[2]!, 10, `needs ${m[1]} ${m[3]}, found ${m[4]}`); }
  for (const m of s.matchAll(/Could not load \[([^\]]+)\] because it (has missing dependencies|is incompatible with|[^:\n]+)(?::\s*([^\n]*))?/g)) { r.stated.push(m[0]); blame(m[1]!.replace(/ [\d.]+$/, ""), 10, m[0].slice(0, 200)); }
  for (const m of s.matchAll(/Skipping \[([^\]]+)\] because ([^\n]+)/g)) { r.stated.push(m[0]); if (!/newer version|already/i.test(m[2]!)) blame(m[1]!.replace(/ [\d.]+$/, ""), 6, m[0].slice(0, 200)); }
  for (const m of s.matchAll(/require mod ([^\s"]+) not found|required mod "([^"]+)" not found/gi)) r.stated.push(m[0]);

  for (const m of s.matchAll(/Mixin apply (?:for mod (\S+) )?failed ([\w.-]+?)(?:\.mixins)?\.json:([\w.$]+)(?: from mod (\S+))?/g)) blame(m[4] ?? m[1] ?? m[2]!, 9, `mixin ${m[3]} failed to apply`);
  for (const m of s.matchAll(/(?:InvalidInjectionException|InjectionError|MixinApplyError)[^\n]*?\b([\w-]+)\.mixins\.json:?([\w.$]*)/g)) blame(m[1]!, 8, `mixin error in ${m[2] || m[1]}`);
  for (const m of s.matchAll(/Could not execute entrypoint stage '[^']+' due to errors, provided by '([^']+)'/g)) { blame(m[1]!, 10, "its entry point threw while starting"); r.stated.push(`Startup stopped while running the entry point of mod "${m[1]}".`); }
  for (const m of s.matchAll(/handler\$\w+\$([\w-]+)\$/g)) blame(m[1]!, 5, "its injected code is on the stack");

  const ex = /^(?:Caused by: |Description: .*\n+)?((?:[\w$]+\.)+[\w$]*(?:Exception|Error)[^\n]*)/m.exec(s) ?? /\b(\w*(?:Exception|Error): [^\n]+)/.exec(s) ?? /(EXCEPTION_[A-Z_]+[^\n]*)/.exec(s);
  r.exception = ex?.[1]?.slice(0, 300) ?? null;
  const causes = [...s.matchAll(/^Caused by: ([^\n]+)/gm)].map((m) => m[1]!.slice(0, 300));
  if (causes.length) r.exception = causes.at(-1)!;

  for (const m of s.matchAll(/^\[(Error|Fatal)\s*:\s*([^\]]+)\]\s*([^\n]*)/gm)) {
    if (r.errors.length < 25) r.errors.push(m[0].slice(0, 240));
    const who = m[2]!.trim();
    if (!/^(BepInEx|Unity Log|HarmonyX?|Preloader)$/i.test(who)) blame(who, 3, m[3]!.slice(0, 160));
  }
  for (const m of s.matchAll(/^\[[\d:.]+\] \[([^\]]+)\] \[ERROR\]\s*([^\n]*)/gmi)) { if (r.errors.length < 25) r.errors.push(m[0].slice(0, 240)); blame(m[1]!, 3, m[2]!.slice(0, 160)); }
  for (const m of s.matchAll(/^.*\/ERROR\]?:?[^\n]*$/gm)) if (!/No data fixer registered/.test(m[0])) if (r.errors.length < 25) r.errors.push(m[0].slice(0, 240));

  // Stack frames: the first frame that belongs to no engine package is the best lead.
  const frames = [...s.matchAll(/^\s*at (?:[\w.-]+\/\/?)?((?:[\w$]+\.)+[\w$<>]+)[^\n]*$/gm)].map((m) => m[1]!).filter((f) => !ENGINE.test(f)).slice(0, 30);
  frames.forEach((f, i) => {
    const p = f.split(".");
    const root = p.length > 3 && /^(com|net|org|io|dev|me|xyz|de|eu|fr|uk|ru|cc|gg)$/.test(p[0]!) ? (p[2] === "mixin" ? p[1]! : p[2]!) : p[0]!;
    blame(root, Math.max(0.5, 4 - i * 0.4), `on the stack: ${f}`);
  });
  for (const m of s.matchAll(/^\s*(?:\[\s*\d+\])?\s*0x[0-9A-F]+\s+([\w-]+\.dll)\+/gim)) if (!/^(skyrimse|fallout4|kernel|ntdll|user32|d3d|nv|vcruntime|ucrtbase|msvcp)/i.test(m[1]!)) blame(m[1]!, 3, "DLL on the crash call stack");
  for (const m of s.matchAll(/([\w-]+\.es[pml])\b/gi)) if ((sus.get(m[1]!.toLowerCase().replace(/[^a-z0-9]/g, ""))?.score ?? 0) < 2) blame(m[1]!, 0.5, "named in the log");
  for (const m of s.matchAll(/(?:MOD:|Mod:|in mod)\s*["']?([\w .\\-]{3,60})/g)) if (r.kind === "project zomboid log") blame(m[1]!.replace(/^\\/, ""), 4, "named in a Lua stack trace");

  // Tie names back to what is really installed.
  for (const x of sus.values()) {
    const k = x.mod.toLowerCase().replace(/[^a-z0-9]/g, "");
    const hit = installed.find((i) => [i.name, i.id ?? ""].some((n) => { const y = n.toLowerCase().replace(/[^a-z0-9]/g, ""); return y.length >= 4 && k.length >= 4 && (y === k || y.includes(k) || k.includes(y)); }));
    if (hit) { x.score *= 1.5; x.mod = hit.name; } else if (installed.length) x.score *= 0.6;
  }
  r.suspects = [...sus.values()].filter((x) => x.score >= 1).sort((a, b) => b.score - a.score).slice(0, 8).map((x) => ({ ...x, score: Math.round(x.score * 10) / 10 }));

  if (/OutOfMemoryError|out of memory/i.test(s)) { r.stated.push("The game ran out of memory."); r.advice.push("Give Java more memory (6 to 8 GB suits most 100 to 200 mod packs) before blaming a mod."); }
  if (/UnsupportedClassVersionError|class file version/i.test(s)) { r.stated.push("A mod was built for a newer Java version than the one running."); r.advice.push("Use Java 21 for Minecraft 1.20.5 and later, Java 17 for 1.18 to 1.20.4."); }
  if (/You need to agree to the EULA/i.test(s)) r.stated.push("The server stopped only because its EULA has not been accepted; mods loaded up to that point.");
  if (r.stated.length) r.advice.push("Fix the problems the loader states first; later errors are often consequences.");
  else if (r.suspects.length) r.advice.push(`Test without ${r.suspects[0]!.mod} first. A mod on the stack is a lead, not proof: it may only have called into the real culprit.`);
  else r.advice.push("Nothing in this log points at a mod. Use test_modpack with bisect to narrow it down.");
  r.summary = r.stated[0] ?? r.exception ?? r.errors[0] ?? "no error found in this log";
  return r;
}
