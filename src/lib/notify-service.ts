import { supabaseAdmin } from "@/lib/supabase/service";
import { defaultMailer } from "@/lib/email/mailer";
import type { NotifyDeps } from "@/lib/notify";
import type { Report } from "@/lib/results";

// Production loaders for notifyRunFinished, over the service-role client (worker only).
export function serviceNotifyDeps(): NotifyDeps {
  const db = supabaseAdmin();
  return {
    mailer: defaultMailer(),
    async loadRun(runId) {
      const { data } = await db
        .from("audit_runs")
        .select("id, site_id, run_label, status, error_code, baseline_run_id, sites(label, url, schedules(cadence))")
        .eq("id", runId)
        .maybeSingle();
      if (!data) return null;
      const site = (Array.isArray(data.sites) ? data.sites[0] : data.sites) as { label: string; url: string; schedules: { cadence: "weekly" | "monthly" } | { cadence: "weekly" | "monthly" }[] | null } | null;
      const sched = Array.isArray(site?.schedules) ? site?.schedules[0] : site?.schedules;
      return {
        run_id: data.id, site_id: data.site_id, site_label: site?.label ?? "Your site", site_url: site?.url ?? "",
        run_label: data.run_label, status: data.status, error_code: data.error_code, baseline_run_id: data.baseline_run_id,
        cadence: sched?.cadence ?? null,
      };
    },
    async loadReports(runId) {
      const { data } = await db.from("audit_results").select("report").eq("run_id", runId);
      return (data ?? []).map((r) => r.report as Report);
    },
  };
}
