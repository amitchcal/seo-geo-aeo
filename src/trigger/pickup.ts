import { logger, schedules } from "@trigger.dev/sdk";
import { pickUpWaiting } from "@/lib/pickup";
import { triggerJob } from "@/lib/queue";
import { supabaseAdmin } from "@/lib/supabase/service";

// Every 2 minutes: start jobs that the website saved but could not hand over. Smallest machine,
// because it only reads three short lists (at about 2 seconds a check, US$1.30 a month).
export const pickupTick = schedules.task({
  id: "pickup-tick",
  cron: "*/2 * * * *",
  machine: "micro",
  maxDuration: 60,
  run: async () => {
    const res = await pickUpWaiting({
      async waiting(table, before) {
        const { data, error } = await supabaseAdmin().from(table).select("id").eq("status", "queued")
          .lt("created_at", before.toISOString()).order("created_at").limit(50);
        if (error) throw new Error(`${table}: ${error.message}`);
        return (data ?? []).map((r) => r.id as string);
      },
      start: triggerJob,
    });
    if (res.started || res.errors.length) logger.info("collected waiting jobs", { ...res });
    return res;
  },
});
