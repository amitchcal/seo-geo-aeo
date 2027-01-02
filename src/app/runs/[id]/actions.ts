"use server";
import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { messageFor } from "@/lib/licensing/messages";
import { enqueueVisitorReview } from "@/lib/queue";
import { VISITOR_MESSAGES } from "@/lib/visitors";

type State = { error?: string } | null;

/** kind: accepted, false_alarm, or clear. The database checks the run and reads the finding itself. */
export async function markFindingAction(runId: string, checkId: string, _prev: State, form: FormData): Promise<State> {
  const { user, workspace } = await requireWorkspace();
  const kind = String(form.get("kind") ?? "");
  const [res] = await adminRpc().call<{ mark_finding: boolean } | boolean>("mark_finding", {
    p_org: workspace.id, p_user: user.id, p_run: runId, p_check: checkId,
    p_kind: kind === "clear" ? null : kind, p_note: String(form.get("note") ?? "") || null,
  });
  if (!(typeof res === "object" ? res.mark_finding : res)) return { error: "This couldn't be saved. Reload the page and try again." };
  revalidatePath(`/runs/${runId}`);
  return null;
}

export async function startVisitorReviewAction(runId: string): Promise<State> {
  const { user, workspace } = await requireWorkspace();
  const db = adminRpc();
  const [r] = await db.call<{ ok: boolean; reason: string; review_id: string | null }>("start_visitor_review", { p_org: workspace.id, p_user: user.id, p_run: runId });
  if (!r.ok) return { error: VISITOR_MESSAGES[r.reason] ?? messageFor(r.reason, { used: 0, limit: 0, resetsAt: null }).body };
  if (!(await enqueueVisitorReview(db, r.review_id!))) return { error: VISITOR_MESSAGES.enqueue_failed };
  revalidatePath(`/runs/${runId}`);
  return null;
}
