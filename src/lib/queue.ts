import { idempotencyKeys, tasks } from "@trigger.dev/sdk";
import type { Rpc } from "@/lib/db/rpc";

// Hands work to the background worker. If the website cannot reach the queue, the job keeps its
// 'queued' row and the worker collects it within about two minutes (src/trigger/pickup.ts), so an
// audit never depends on that link. AUDIT_QUEUE=inline runs jobs in this process (local only).

/** Every kind of job: its table, its task in src/trigger, and the name of its id in the payload. */
export const JOBS = {
  audit: { table: "audit_runs", task: "audit-run", idField: "runId" },
  research: { table: "research_reports", task: "research-run", idField: "researchId" },
  visitors: { table: "visitor_reviews", task: "visitor-review", idField: "reviewId" },
} as const;
export type JobKind = keyof typeof JOBS;

/**
 * Puts one job on the worker's queue. Safe to repeat: one key allows one job. The key is global
 * because, inside a task, a plain string key is private to that task and would allow a second start.
 */
export async function triggerJob(kind: JobKind, id: string): Promise<void> {
  const { task, idField } = JOBS[kind];
  await tasks.trigger(task, { [idField]: id }, { idempotencyKey: await idempotencyKeys.create(`${task}-${id}`, { scope: "global" }) });
}

async function enqueue(kind: JobKind, id: string): Promise<boolean> {
  if (process.env.AUDIT_QUEUE === "inline") {
    const w = await import("@/worker/inline");
    void { audit: w.runInline, research: w.runResearchInline, visitors: w.runVisitorReviewInline }[kind](id);
    return true;
  }
  await triggerJob(kind, id).catch((e) => console.error(`${kind} job left for the worker to collect`, id, e instanceof Error ? e.message : e));
  return true;
}

/** These resolve to true once the job is started or waiting for the worker. */
export const enqueueRun = (_db: Rpc, runId: string) => enqueue("audit", runId);
export const enqueueResearch = (_db: Rpc, researchId: string) => enqueue("research", researchId);
export const enqueueVisitorReview = (_db: Rpc, reviewId: string) => enqueue("visitors", reviewId);
