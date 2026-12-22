"use server";
import { redirect } from "next/navigation";
import { requireWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { addSite } from "@/lib/sites";
import { startRun } from "@/lib/runs";
import { enqueueRun } from "@/lib/queue";
import { saveSchedule } from "@/lib/schedules";
import { revalidatePath } from "next/cache";

export async function addSiteAction(_prev: { error?: string; reason?: string } | null, form: FormData) {
  const { user, workspace } = await requireWorkspace();
  const result = await addSite(adminRpc(), {
    orgId: workspace.id,
    userId: user.id,
    url: String(form.get("url") ?? ""),
    label: String(form.get("label") ?? ""),
  });
  if (!result.ok) return { error: result.message, reason: result.reason };
  redirect(`/sites/${result.siteId}/audit?new=1`);
}

export async function startRunAction(siteId: string, _prev: { reason?: string } | null, form: FormData) {
  const { user, workspace } = await requireWorkspace();
  const choice = String(form.get("audits") ?? "all");
  const skills = choice === "all" ? ["seo-audit", "aeo-audit", "geo-audit"] : [choice];
  const result = await startRun(adminRpc(), { orgId: workspace.id, userId: user.id, siteId, skills });
  if (!result.ok) return { reason: result.reason, used: result.runsUsed, limit: result.runsLimit, resetsAt: result.resetsAt };
  if (!(await enqueueRun(adminRpc(), result.runId))) return { reason: "enqueue_failed", used: 0, limit: 0, resetsAt: null };
  redirect(`/runs/${result.runId}`);
}

export interface ScheduleState { ok?: boolean; reason?: string; nextRunAt?: string | null }

export async function saveScheduleAction(siteId: string, _prev: ScheduleState | null, form: FormData): Promise<ScheduleState> {
  const { user, workspace } = await requireWorkspace();
  const cadence = String(form.get("cadence") ?? "off");
  if (!["off", "weekly", "monthly"].includes(cadence)) return { reason: "invalid_cadence" };
  const choice = String(form.get("audits") ?? "all");
  const skills = choice === "all" ? ["seo-audit", "aeo-audit", "geo-audit"] : [choice];
  const res = await saveSchedule(adminRpc(), {
    orgId: workspace.id, userId: user.id, siteId, cadence: cadence as "off" | "weekly" | "monthly", skills, notify: form.get("notify") === "on",
  });
  if (!res.ok) return { reason: res.reason };
  revalidatePath(`/sites/${siteId}`);
  return { ok: true, nextRunAt: res.nextRunAt };
}
