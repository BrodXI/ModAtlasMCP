import { store } from "../db.ts";

/**
 * Optional semantic re-ranking through an Ollama-compatible endpoint (POST /api/embed).
 * Off by default: nothing is sent anywhere unless the user configures a URL.
 */
export async function semanticScores(cfg: { url: string; model: string }, query: string, texts: string[], signal?: AbortSignal): Promise<number[]> {
  const db = store();
  const key = (t: string): string => `emb:${cfg.model}:${t.slice(0, 400)}`;
  const all = [query, ...texts];
  const vecs = all.map((t) => db.kv<number[]>(key(t)));
  const miss = all.map((_, i) => i).filter((i) => !vecs[i]);
  if (miss.length) {
    const stop = AbortSignal.timeout(6000);
    const r = await fetch(new URL("/api/embed", cfg.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: cfg.model, input: miss.map((i) => all[i]!.slice(0, 1200)) }), signal: signal ? AbortSignal.any([signal, stop]) : stop });
    if (!r.ok) throw new Error(`embedding endpoint returned ${r.status}`);
    const j = (await r.json()) as { embeddings: number[][] };
    if (j.embeddings?.length !== miss.length) throw new Error("embedding endpoint returned the wrong number of vectors");
    db.tx(() => miss.forEach((i, n) => { vecs[i] = j.embeddings[n]!.map((x) => Math.round(x * 1e4) / 1e4); db.setKv(key(all[i]!), vecs[i]); }));
  }
  const q = vecs[0]!;
  const cos = (a: number[], b: number[]): number => {
    let d = 0, x = 0, y = 0;
    for (let i = 0; i < a.length; i++) { d += a[i]! * b[i]!; x += a[i]! ** 2; y += b[i]! ** 2; }
    return d / (Math.sqrt(x * y) || 1);
  };
  return vecs.slice(1).map((v) => Math.max(0, cos(q, v!)));
}
