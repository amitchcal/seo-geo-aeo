import { tasks } from "@trigger.dev/sdk";
import type { Rpc } from "@/lib/db/rpc";
import type { auditRun } from "@/trigger/audit-run";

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
