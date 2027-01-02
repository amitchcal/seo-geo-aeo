import { serviceRpc } from "@/lib/supabase/service";
import { claudeReviewer } from "./claude-reviewer";
import { processRun } from "./process-run";
import { notifyRunFinished } from "@/lib/notify";
import { serviceNotifyDeps } from "@/lib/notify-service";

/** Local development only: run an audit in this process, without the queue or retries. */
export async function runInline(runId: string) {
  const res = await processRun(serviceRpc(), runId, { reviewer: claudeReviewer(), finalAttempt: true }).catch((e) => ({ status: "failed", detail: String(e) }));
  console.info("inline audit run", runId, res);
  if (res.status === "done") await import("./screens").then((m) => m.saveScreens(serviceRpc(), runId)).catch((e) => console.error("screenshots", runId, String(e)));
  await notifyRunFinished(serviceRpc(), runId, serviceNotifyDeps()).catch((e) => console.error("summary email", runId, e));
}

/** Local development only: run a research report in this process. */
export async function runResearchInline(researchId: string) {
  const { claudeAssistant } = await import("./claude-assistant");
  const { processResearch } = await import("./research");
  console.info("inline research", researchId, await processResearch(serviceRpc(), researchId, { assistant: claudeAssistant() }).catch((e) => String(e)));
}

/** Local development only: run a visitor review in this process. */
export async function runVisitorReviewInline(reviewId: string) {
  const { claudeVisitorReader, processVisitorReview } = await import("./visitors");
  console.info("inline visitor review", reviewId, await processVisitorReview(serviceRpc(), reviewId, { reader: claudeVisitorReader() }).catch((e) => String(e)));
}
