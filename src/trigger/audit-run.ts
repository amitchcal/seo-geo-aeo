import { logger, queue, task } from "@trigger.dev/sdk";
import { serviceRpc } from "@/lib/supabase/service";
import { claudeReviewer } from "@/worker/claude-reviewer";
import { processRun } from "@/worker/process-run";
import { notifyRunFinished } from "@/lib/notify";
import { serviceNotifyDeps } from "@/lib/notify-service";
import { runScreens } from "./visitors";

// Background job for one audit run. The payload holds only the run id; the site,
// skills and page cap come from the database row written by start_run.

const MAX_ATTEMPTS = 3;

export const auditQueue = queue({ name: "audits", concurrencyLimit: Number(process.env.AUDIT_WORKER_CONCURRENCY ?? 5) });

export const auditRun = task({
  id: "audit-run",
  queue: auditQueue,
  maxDuration: 60 * 60, // seconds; a 300-page crawl at 1 page/s plus review fits well inside
  retry: { maxAttempts: MAX_ATTEMPTS, factor: 2, minTimeoutInMs: 30_000, maxTimeoutInMs: 5 * 60_000 },
  run: async (payload: { runId: string }, { ctx }) => {
    const res = await processRun(serviceRpc(), payload.runId, {
      reviewer: claudeReviewer(),
      finalAttempt: ctx.attempt.number >= MAX_ATTEMPTS,
      scriptEnv: process.env.PSI_API_KEY ? { PSI_API_KEY: process.env.PSI_API_KEY } : undefined,
    });
    logger.info("audit run finished", { runId: payload.runId, ...res });
    // Throwing hands the run back to the queue for a retry with backoff.
    if (res.status === "retry") throw new Error(`retryable failure: ${res.code}`);
    // Screenshots are a separate job: the results are ready without them.
    if (res.status === "done") await runScreens.trigger({ runId: payload.runId }, { idempotencyKey: `run-screens-${payload.runId}` }).catch((e) => logger.warn("screenshots not queued", { error: String(e) }));
    // Scheduled runs email a summary (or a plain failure note). Never fails the job.
    if (res.status === "done" || res.status === "failed") {
      const sent = await notifyRunFinished(serviceRpc(), payload.runId, serviceNotifyDeps()).catch((e) => `error: ${e instanceof Error ? e.message : e}`);
      logger.info("summary email", { runId: payload.runId, sent });
    }
    return res;
  },
});
