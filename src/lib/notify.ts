import type { Rpc } from "@/lib/db/rpc";
import { APP_NAME, APP_URL } from "@/lib/config";
import type { Mailer } from "@/lib/email/mailer";
import { runFailedEmail, runSummaryEmail, type SummaryContext } from "@/lib/email/run-summary";
import type { Report } from "@/lib/results";

// Sends the summary email once a scheduled run has finished (done or failed).
// claim_run_notification makes it once-only; a failed send releases the claim so a retry can send it.

interface RunInfo {
  run_id: string; site_id: string; site_label: string; site_url: string; run_label: string;
  status: string; error_code: string | null; cadence: "weekly" | "monthly" | null; baseline_run_id: string | null;
}

export interface NotifyDeps {
  mailer: Mailer;
  loadRun: (runId: string) => Promise<RunInfo | null>;
  loadReports: (runId: string) => Promise<Report[]>;
}

export async function notifyRunFinished(db: Rpc, runId: string, deps: NotifyDeps): Promise<"sent" | "skipped" | "no_recipients" | "failed"> {
  const [claim] = await db.call<{ claim_run_notification: boolean }>("claim_run_notification", { p_run: runId });
  if (!(claim?.claim_run_notification ?? claim)) return "skipped";
  const to = (await db.call<{ email: string }>("run_notification_recipients", { p_run: runId })).map((r) => r.email);
  const run = await deps.loadRun(runId);
  if (!to.length || !run) return "no_recipients";

  const ctx: SummaryContext = {
    appName: APP_NAME, appUrl: APP_URL, siteLabel: run.site_label, siteUrl: run.site_url, siteId: run.site_id,
    runId, runLabel: run.run_label, cadence: run.cadence ?? "weekly",
  };
  const mail = run.status === "done"
    ? runSummaryEmail(await deps.loadReports(runId), run.baseline_run_id ? await deps.loadReports(run.baseline_run_id) : [], ctx)
    : runFailedEmail(run.error_code, ctx);
  const res = await deps.mailer.send({ to, ...mail, idempotencyKey: `run-summary-${runId}` });
  if (!res.ok) {
    console.error("summary email failed", runId, res.error);
    await db.call("release_run_notification", { p_run: runId });
    return "failed";
  }
  return "sent";
}
