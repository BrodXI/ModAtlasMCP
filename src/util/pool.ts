/** Runs `fn` over `items` with bounded concurrency, keeping order. Stops scheduling once aborted. */
export async function mapPool<T, R>(items: readonly T[], n: number, fn: (t: T, i: number) => Promise<R>, signal?: AbortSignal): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        signal?.throwIfAborted();
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}
export const uniq = <T>(a: Iterable<T>): T[] => [...new Set(a)];
export function uniqBy<T>(a: Iterable<T>, k: (t: T) => string): T[] {
  const m = new Map<string, T>();
  for (const x of a) if (!m.has(k(x))) m.set(k(x), x);
  return [...m.values()];
}
