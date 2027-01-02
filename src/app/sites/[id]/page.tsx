import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { AppHeader, LinkButton } from "@/components/ui";
import { SKILL_INFO, SKILLS } from "@/lib/runs";
import { scoreBand, scoreTrend, type Report, type SkillName } from "@/lib/results";
import { ScoreTrend } from "@/components/results/trend";
import { SearchTeam } from "@/components/team";
import { searchTeam } from "@/lib/team";
import { applyMarks, MARK_COLUMNS, type StoredMark } from "@/lib/marks";
import type { ResearchReport } from "@/lib/research";
import { ScheduleForm } from "./schedule-form";
import { adminRpc } from "@/lib/supabase/admin";
import { getEntitlement } from "@/lib/licensing/entitlements";
import { skipReasonText } from "@/lib/schedules";

export const metadata: Metadata = { title: "Site history" };

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const statusText: Record<string, string> = {
  queued: "Waiting to start", crawling: "Running", analyzing: "Running", scoring: "Running", saving: "Running", done: "Complete", failed: "Didn't finish",
};

export default async function SitePage({ params }: { params: Promise<{ id: string }> }) {
  const { user, workspace } = await requireWorkspace();
  const { id } = await params;
  const supabase = await supabaseServer();
  const { data: site } = await supabase
    .from("sites")
    .select("id, label, url, audit_runs(id, run_label, status, created_at, skills, audit_results(skill, score))")
    .eq("id", id).eq("org_id", workspace.id).maybeSingle();
  if (!site) notFound();
  const runs = [...(site.audit_runs ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const trend = scoreTrend(runs.map((r) => ({
    run_label: r.run_label, created_at: r.created_at, status: r.status,
    scores: Object.fromEntries((r.audit_results ?? []).map((x) => [x.skill, x.score === null ? null : Number(x.score)])) as Partial<Record<SkillName, number | null>>,
  })));
  const busy = runs.some((r) => !["done", "failed"].includes(r.status));
  const lastDone = runs.find((r) => r.status === "done");
  const [{ data: sched }, ent, { data: results }, { data: research }, { data: marks }] = await Promise.all([
    supabase.from("schedules").select("cadence, skills, notify_user_ids, next_run_at, enabled, last_skip_reason").eq("site_id", site.id).maybeSingle(),
    getEntitlement(adminRpc(), workspace.id),
    lastDone ? supabase.from("audit_results").select("report").eq("run_id", lastDone.id) : Promise.resolve({ data: null }),
    supabase.from("research_reports").select("report").eq("site_id", site.id).eq("status", "done").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("finding_marks").select(MARK_COLUMNS).eq("site_id", site.id),
  ]);
  const team = searchTeam(results ? applyMarks(results.map((r) => r.report as Report), (marks ?? []) as StoredMark[]) : null, (research?.report as ResearchReport | undefined) ?? null);
  const skipped = skipReasonText(sched?.last_skip_reason ?? null);

  return (
    <>
      <AppHeader workspace={workspace.name} />
      <main className="mx-auto max-w-5xl px-6 py-10">
        <p className="text-sm text-ink-muted"><Link href="/sites" className="hover:text-accent">Your sites</Link></p>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-semibold">{site.label}</h1>
            <p className="mt-1 text-sm text-ink-muted">{site.url}</p>
          </div>
          <span className="flex flex-wrap gap-3">
            <LinkButton href={`/sites/${site.id}/research`} variant="quiet">Market research</LinkButton>
            {!busy && <LinkButton href={`/sites/${site.id}/audit`}>{runs.length ? "Run a new audit" : "Run the first audit"}</LinkButton>}
          </span>
        </div>

        <SearchTeam members={team} siteId={site.id} runId={lastDone?.id} />
        <ScoreTrend trend={trend} />

        <section className="mt-8 rounded-lg border border-rule bg-surface p-5">
          <h2 className="text-sm font-medium text-ink-muted">Scheduled audits</h2>
          {ent.schedule_cadence === "none" ? (
            <p className="mt-2 text-sm">Scheduled audits aren&apos;t part of your current plan. <Link href="/settings/plan" className="text-accent underline underline-offset-4">See plans</Link></p>
          ) : (
            <div className="mt-3">
              {skipped && <p className="mb-3 text-sm text-critical">{skipped}</p>}
              <ScheduleForm
                siteId={site.id}
                allowed={ent.schedule_cadence}
                current={sched ? { cadence: sched.cadence, skills: sched.skills, notifyMe: (sched.notify_user_ids ?? []).includes(user.id), nextRunAt: sched.next_run_at, enabled: sched.enabled } : null}
              />
            </div>
          )}
        </section>

        {runs.length === 0 ? (
          <div className="mt-8 rounded-lg border border-dashed border-rule bg-surface p-10 text-center">
            <p className="font-serif text-xl">No audits yet</p>
            <p className="mx-auto mt-2 max-w-md text-ink-muted">Your first audit reads the site and shows what to fix first.</p>
          </div>
        ) : (
          <table className="mt-8 w-full overflow-hidden rounded-lg border border-rule bg-surface text-sm">
            <caption className="sr-only">Audit history</caption>
            <thead className="bg-paper text-left text-ink-muted">
              <tr>
                <th className="px-4 py-3 font-medium">Date</th>
                {SKILLS.map((s) => <th key={s} className="px-4 py-3 font-medium">{SKILL_INFO[s].short}</th>)}
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {runs.map((r) => {
                const scores = Object.fromEntries((r.audit_results ?? []).map((x) => [x.skill, x.score === null ? null : Number(x.score)]));
                return (
                  <tr key={r.id}>
                    <td className="px-4 py-3">{shortDate(r.created_at)}<br /><span className="text-ink-muted">{r.run_label}</span></td>
                    {SKILLS.map((s) => {
                      const v = scores[s];
                      return (
                        <td key={s} className="px-4 py-3">
                          {v === undefined ? <span className="text-ink-muted">–</span>
                            : <span className={scoreBand(v).tone === "poor" ? "text-critical" : ""}>{v === null ? "–" : Math.round(v)}</span>}
                        </td>
                      );
                    })}
                    <td className="px-4 py-3">{statusText[r.status] ?? r.status}</td>
                    <td className="px-4 py-3 text-right">
                      <Link href={`/runs/${r.id}`} className="font-medium text-accent underline underline-offset-4">
                        {r.status === "done" ? "View results" : r.status === "failed" ? "Details" : "View progress"}
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </main>
    </>
  );
}
