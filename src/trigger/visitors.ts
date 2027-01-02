import { logger, queue, task } from "@trigger.dev/sdk";
import { serviceRpc } from "@/lib/supabase/service";
import { saveScreens } from "@/worker/screens";
import { claudeVisitorReader, processVisitorReview } from "@/worker/visitors";

// Jobs that need a browser. They run on a 2 GB machine, apart from the audit, so a heavy page
// can't take an audit down with it. At $0.000085 a second a minute costs about half a US cent.
const browserQueue = queue({ name: "browser", concurrencyLimit: 2 });
const common = { queue: browserQueue, machine: "medium-1x", maxDuration: 10 * 60, retry: { maxAttempts: 1 } } as const;

export const runScreens = task({
  id: "run-screens", ...common,
  run: async (payload: { runId: string }) => {
    const saved = await saveScreens(serviceRpc(), payload.runId);
    logger.info("screenshots saved", { runId: payload.runId, saved });
    return { saved };
  },
});

export const visitorReview = task({
  id: "visitor-review", ...common,
  run: async (payload: { reviewId: string }) => {
    const res = await processVisitorReview(serviceRpc(), payload.reviewId, { reader: claudeVisitorReader() });
    logger.info("visitor review finished", { reviewId: payload.reviewId, ...res });
    return res;
  },
});
