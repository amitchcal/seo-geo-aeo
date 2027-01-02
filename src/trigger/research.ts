import { logger, task } from "@trigger.dev/sdk";
import { serviceRpc } from "@/lib/supabase/service";
import { claudeAssistant } from "@/worker/claude-assistant";
import { processResearch } from "@/worker/research";
import { auditQueue } from "./audit-run";

// Background job for one market research report. One attempt: every try spends model credit.
export const researchRun = task({
  id: "research-run",
  queue: auditQueue,
  maxDuration: 30 * 60,
  retry: { maxAttempts: 1 },
  run: async (payload: { researchId: string }) => {
    const assistant = claudeAssistant();
    const res = await processResearch(serviceRpc(), payload.researchId, { assistant });
    logger.info("research finished", { researchId: payload.researchId, ...res, usd: assistant.cost(), ...assistant.usage() });
    return res;
  },
});
