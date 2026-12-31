"use server";
import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";
import { messageFor } from "@/lib/licensing/messages";
import { enqueueResearch } from "@/lib/queue";
import { parseResearchInputs, RESEARCH_MESSAGES, startResearch, withEarlierQuestions, type ResearchReport } from "@/lib/research";

export async function startResearchAction(siteId: string, _prev: { error?: string } | null, form: FormData): Promise<{ error?: string }> {
  const { user, workspace } = await requireWorkspace();
  const supabase = await supabaseServer();
  const { data: site } = await supabase.from("sites").select("host").eq("id", siteId).eq("org_id", workspace.id).maybeSingle();
  if (!site) return { error: "This site was removed." };
  const field = (k: string) => String(form.get(k) ?? "");
  const parsed = parseResearchInputs({ brand: field("brand"), offer: field("offer"), market: field("market"), rivals: field("rivals") }, site.host);
  if (!parsed.ok) return { error: parsed.message };
  // The same business asks the same questions again, so results can be compared over time.
  const { data: last } = await supabase.from("research_reports").select("report").eq("site_id", siteId).eq("status", "done").order("created_at", { ascending: false }).limit(1).maybeSingle();
  const inputs = withEarlierQuestions(parsed.inputs, last?.report as ResearchReport | undefined);
  const res = await startResearch(adminRpc(), { orgId: workspace.id, userId: user.id, siteId, inputs });
  if (!res.ok) return { error: RESEARCH_MESSAGES[res.reason] ?? messageFor(res.reason, { used: 0, limit: 0, resetsAt: null }).body };
  if (!(await enqueueResearch(adminRpc(), res.id))) return { error: RESEARCH_MESSAGES.enqueue_failed };
  revalidatePath(`/sites/${siteId}/research`);
  return {};
}
