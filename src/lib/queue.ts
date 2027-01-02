import { tasks } from "@trigger.dev/sdk";
import type { Rpc } from "@/lib/db/rpc";
import type { auditRun } from "@/trigger/audit-run";
import type { researchRun } from "@/trigger/research";
import type { visitorReview } from "@/trigger/visitors";

/**
 * Hands a started run to the background worker. If the queue cannot be reached the
 * run is closed as failed, which returns its audit credit, and false is returned.
 * AUDIT_QUEUE=inline runs the job inside this server process (local development only).
 */
export async function enqueueRun(db: Rpc, runId: string): Promise<boolean> {
  try {
    if (process.env.AUDIT_QUEUE === "inline") {
      const { runInline } = await import("@/worker/inline");
      void runInline(runId);
      return true;
    }
    await tasks.trigger<typeof auditRun>("audit-run", { runId }, { idempotencyKey: `audit-run-${runId}` });
    return true;
  } catch (e) {
    console.error("enqueue failed", runId, e instanceof Error ? e.message : e);
    await db.call("finish_run", { p_run: runId, p_ok: false, p_error_code: "enqueue_failed" }).catch(() => {});
    return false;
  }
}

/** Hands a research report to the worker; closes it as failed if the queue can't be reached. */
export async function enqueueResearch(db: Rpc, researchId: string): Promise<boolean> {
  try {
    if (process.env.AUDIT_QUEUE === "inline") {
      const { runResearchInline } = await import("@/worker/inline");
      void runResearchInline(researchId);
      return true;
    }
    await tasks.trigger<typeof researchRun>("research-run", { researchId }, { idempotencyKey: `research-run-${researchId}` });
    return true;
  } catch (e) {
    console.error("research enqueue failed", researchId, e instanceof Error ? e.message : e);
    await db.call("finish_research", { p_id: researchId, p_report: null, p_error_code: "enqueue_failed", p_cost: 0 }).catch(() => {});
    return false;
  }
}

/** Hands a visitor review to the worker; closes it as failed if the queue can't be reached. */
export async function enqueueVisitorReview(db: Rpc, reviewId: string): Promise<boolean> {
  try {
    if (process.env.AUDIT_QUEUE === "inline") {
      const { runVisitorReviewInline } = await import("@/worker/inline");
      void runVisitorReviewInline(reviewId);
      return true;
    }
    await tasks.trigger<typeof visitorReview>("visitor-review", { reviewId }, { idempotencyKey: `visitor-review-${reviewId}` });
    return true;
  } catch (e) {
    console.error("visitor review enqueue failed", reviewId, e instanceof Error ? e.message : e);
    await db.call("finish_visitor_review", { p_id: reviewId, p_report: null, p_error_code: "enqueue_failed", p_cost: 0 }).catch(() => {});
    return false;
  }
}
