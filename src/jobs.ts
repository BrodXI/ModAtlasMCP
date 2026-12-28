import { randomBytes } from "node:crypto";

export interface Job { id: string; kind: string; state: "running" | "done" | "failed" | "cancelled"; note: string; done: number; total: number; startedAt: number; endedAt: number | null; result: unknown; error: string | null }
interface Live { job: Job; abort: AbortController; finished: Promise<void>; listeners: Set<(j: Job) => void> }
const jobs = new Map<string, Live>();
export type Progress = (note: string, done?: number, total?: number) => void;

/** Runs work in the background. Callers wait as long as they like and poll afterwards. */
export function startJob(kind: string, fn: (signal: AbortSignal, progress: Progress) => Promise<unknown>): Live {
  const abort = new AbortController();
  const job: Job = { id: `job_${randomBytes(4).toString("hex")}`, kind, state: "running", note: "starting", done: 0, total: 0, startedAt: Date.now(), endedAt: null, result: null, error: null };
  const listeners = new Set<(j: Job) => void>();
  const finished = (async () => {
    try {
      job.result = await fn(abort.signal, (note, done, total) => { job.note = note; if (done !== undefined) job.done = done; if (total !== undefined) job.total = total; listeners.forEach((l) => l(job)); });
      job.state = "done";
    } catch (e) {
      job.state = abort.signal.aborted ? "cancelled" : "failed";
      job.error = abort.signal.aborted ? null : (e as Error).message;
    }
    job.endedAt = Date.now();
  })();
  const live = { job, abort, finished, listeners };
  jobs.set(job.id, live);
  const old = [...jobs.values()].filter((l) => l.job.state !== "running");
  for (const l of old.slice(0, Math.max(0, old.length - 30))) jobs.delete(l.job.id);
  return live;
}
export const getJob = (id: string): Live | undefined => jobs.get(id);
export const allJobs = (): Job[] => [...jobs.values()].map((l) => l.job);
/** Resolves when the job ends or `ms` passes, whichever is first. */
export async function waitJob(l: Live, ms: number): Promise<Job> {
  let t: NodeJS.Timeout | undefined;
  await Promise.race([l.finished, new Promise<void>((r) => { t = setTimeout(r, ms); })]);
  clearTimeout(t);
  return l.job;
}
