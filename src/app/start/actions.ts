"use server";
import { redirect } from "next/navigation";
import { requireWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";
import { addSite } from "@/lib/sites";
import { startRun, SKILLS } from "@/lib/runs";
import { enqueueRun } from "@/lib/queue";
import { normalizeSiteUrl } from "@/lib/net/ssrf";

const REASON_TEXT: Record<string, string> = {
  rate_limited: "Several audits were started in the last hour. Please wait a little and try again.",
  run_limit: "This month's audits are used up.",
  run_in_progress: "An audit of this site is already running.",
  enqueue_failed: "The audit couldn't be queued. Please try again in a minute.",
};

/** One step: enter an address, and the audit starts. Reuses the site if it is already saved. */
export async function quickAuditAction(_prev: { error?: string } | null, form: FormData) {
  const { user, workspace } = await requireWorkspace();
  const raw = String(form.get("url") ?? "").trim();
  if (!raw) return { error: "Enter a website address." };

  let host: string;
  try { host = normalizeSiteUrl(raw).hostname; } catch { return { error: "That doesn't look like a website address." }; }

  const supabase = await supabaseServer();
  const bare = host.replace(/^www\./, "");
  const { data: existing } = await supabase.from("sites").select("id, url")
    .eq("org_id", workspace.id).is("archived_at", null).in("host", [bare, `www.${bare}`]).limit(1);

  let siteId = existing?.[0]?.id as string | undefined;
  if (!siteId) {
    const added = await addSite(adminRpc(), { orgId: workspace.id, userId: user.id, url: raw });
    if (!added.ok) return { error: added.message };
    siteId = added.siteId;
  }

  const run = await startRun(adminRpc(), { orgId: workspace.id, userId: user.id, siteId, skills: [...SKILLS] });
  if (!run.ok) return { error: REASON_TEXT[run.reason] ?? `The audit couldn't start (${run.reason}).` };
  if (!(await enqueueRun(adminRpc(), run.runId))) return { error: REASON_TEXT.enqueue_failed };
  redirect(`/runs/${run.runId}`);
}
