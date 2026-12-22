import { logger, schedules } from "@trigger.dev/sdk";
import { serviceRpc } from "@/lib/supabase/service";
import { runDueSchedules } from "@/lib/schedules";
import { enqueueRun } from "@/lib/queue";

// Every 15 minutes: start the scheduled audits that are due. Each slot runs at most once
// (claim_due_schedules advances it first), so an overlapping or retried tick is harmless.
export const scheduleTick = schedules.task({
  id: "schedule-tick",
  cron: "*/15 * * * *",
  maxDuration: 300,
  run: async () => {
    const res = await runDueSchedules(serviceRpc(), { enqueue: enqueueRun });
    logger.info("schedule tick", { started: res.started.length, skipped: res.skipped });
    return res;
  },
});
