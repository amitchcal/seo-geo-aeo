import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { AppHeader, LinkButton, Notice } from "@/components/ui";
import { RunProgress } from "@/components/results/progress";
import { VisibilityPanel } from "@/components/results/visibility";
import type { ResearchReport } from "@/lib/research";
import { ResultsOverview } from "@/components/results/overview";
import { TopPriorities } from "@/components/results/priorities";
import { FindingsByAudit } from "@/components/results/findings";
import { Downloads } from "@/components/results/downloads";
import { adminRpc } from "@/lib/supabase/admin";
import { getEntitlement } from "@/lib/licensing/entitlements";
import { comparisonDetail, SKILL_ORDER, topPriorities, type ComparisonDetail, type Report } from "@/lib/results";
import { WhatChanged } from "@/components/results/what-changed";
import { applyMarks, MARK_COLUMNS, type StoredMark } from "@/lib/marks";
import { PageViews } from "@/components/results/page-views";
import { runFailureMessage } from "@/lib/run-messages";

export const metadata: Metadata = { title: "Audit results" };

const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });

export default async function RunPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ audit?: string }>;
}) {
  const { workspace } = await requireWorkspace();
  const { id } = await params;
  const { audit } = await searchParams;
  const supabase = await supabaseServer();

  // Row-level security limits every read to the user's workspaces; org_id narrows to the current one.
  const { data: run } = await supabase
    .from("audit_runs")
    .select("id, run_label, status, error_code, skills, created_at, finished_at, pages_crawled, plan_snapshot, site_id, baseline_run_id, sites(label, url)")
    .eq("id", id).eq("org_id", workspace.id).maybeSingle();
  if (!run) notFound();
  const site = run.sites as unknown as { label: string; url: string } | null;
  const label = site?.label ?? "your site";

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="text-sm text-ink-muted"><Link href={`/sites/${run.site_id}`} className="hover:text-accent">{label}</Link></p>
        <h1 className="mt-1 text-3xl font-semibold">Audit of {label}</h1>
        <p className="mt-1 text-sm text-ink-muted">{longDate(run.created_at)} · {run.run_label}</p>
      </div>
    </div>
  );

  if (run.status === "failed") {
    return (
      <>
        <AppHeader workspace={workspace.name} />
        <main className="mx-auto max-w-3xl px-6 py-10">
          {header}
          <div className="mt-8">
            <Notice tone="critical" title="This audit didn't finish" action={{ label: "Run the audit again", href: `/sites/${run.site_id}/audit` }}>
              {runFailureMessage(run.error_code)}
            </Notice>
          </div>
        </main>
      </>
    );
  }

  if (run.status !== "done") {
    const { data: latest } = await supabase
      .from("run_events").select("message").eq("run_id", run.id).order("id", { ascending: false }).limit(1).maybeSingle();
    const pages = (run.plan_snapshot as { pages_per_run?: number } | null)?.pages_per_run;
    return (
      <>
        <AppHeader workspace={workspace.name} />
        <main className="mx-auto max-w-3xl px-6 py-10">
          {header}
          <RunProgress status={run.status} latest={latest?.message} pages={pages} />
        </main>
      </>
    );
  }

  const [{ data: rows }, { data: marks }, { data: screens }, { data: reviews }] = await Promise.all([
    supabase.from("audit_results").select("skill, report").eq("run_id", run.id),
    supabase.from("finding_marks").select(MARK_COLUMNS).eq("site_id", run.site_id),
    supabase.from("run_screens").select("position, device, url, taken_at").eq("run_id", run.id).order("position").order("device"),
    supabase.from("visitor_reviews").select("status, error_code, report, created_at").eq("run_id", run.id).order("created_at", { ascending: false }).limit(5),
  ]);
  const reports = applyMarks((rows ?? []).map((r) => r.report as Report), (marks ?? []) as StoredMark[])
    .sort((a, b) => SKILL_ORDER.indexOf(a.audit.skill) - SKILL_ORDER.indexOf(b.audit.skill));
  if (reports.length === 0) notFound();
  const [ent, { data: tested }] = await Promise.all([
    getEntitlement(adminRpc(), workspace.id),
    supabase.from("research_reports").select("report, created_at").eq("site_id", run.site_id).eq("status", "done").order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);

  // Before/after: only when this run has a finished baseline with comparable results.
  let changes: { details: ComparisonDetail[]; label: string; date: string } | null = null;
  if (run.baseline_run_id && reports.some((r) => r.comparison)) {
    const { data: base } = await supabase
      .from("audit_runs").select("run_label, created_at, audit_results(skill, report)").eq("id", run.baseline_run_id).maybeSingle();
    const prev = new Map((base?.audit_results ?? []).map((x) => [x.skill, x.report as Report]));
    const details = reports.map((r) => comparisonDetail(r, prev.get(r.audit.skill))).filter((d): d is ComparisonDetail => d !== null);
    if (base && details.length) changes = { details, label: base.run_label, date: longDate(base.created_at) };
  }

  return (
    <>
      <AppHeader workspace={workspace.name} />
      <main className="mx-auto max-w-5xl px-6 py-10">
        {header}
        <ResultsOverview reports={reports} />
        <VisibilityPanel report={(tested?.report as ResearchReport | undefined) ?? null} date={tested ? longDate(tested.created_at) : null} siteId={run.site_id} />
        {changes && <WhatChanged details={changes.details} previousLabel={changes.label} previousDate={changes.date} />}
        <TopPriorities items={topPriorities(reports)} />
        <PageViews runId={run.id} screens={screens ?? []} reviews={reviews ?? []} date={screens?.[0] ? longDate(screens[0].taken_at) : null} />
        <Downloads runId={run.id} reports={reports} exportsAllowed={ent.exports && ent.mode !== "none"} />
        <FindingsByAudit reports={reports} active={audit ?? reports[0].audit.skill} runId={run.id} siteUrl={site?.url ?? label} />
        <section className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-rule pt-6">
          <p className="text-sm text-ink-muted">
            Read {run.pages_crawled} page{run.pages_crawled === 1 ? "" : "s"}. Made changes? Run the audit again to see what’s fixed.
          </p>
          <span className="flex flex-wrap gap-3">
            <LinkButton href={`/sites/${run.site_id}/research`} variant="quiet">Market research</LinkButton>
            <LinkButton href={`/sites/${run.site_id}/audit`} variant="quiet">Re-run audit</LinkButton>
          </span>
        </section>
      </main>
    </>
  );
}
