import type { Metadata } from "next";
import Link from "next/link";
import { requireWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";
import { getEntitlement } from "@/lib/licensing/entitlements";
import { messageFor } from "@/lib/licensing/messages";
import { ATTENTION_TEXT, filterRows, portfolioRows, type PortfolioSiteIn } from "@/lib/portfolio";
import { AppHeader, inputClass, LinkButton, Notice } from "@/components/ui";

export const metadata: Metadata = { title: "Your sites" };

const when = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const signed = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n)}`;

/** All sites in one table: the overview for a business, the client dashboard for an agency. */
export default async function SitesPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { workspace } = await requireWorkspace();
  const { q = "" } = await searchParams;
  const [ent, usage] = await Promise.all([
    getEntitlement(adminRpc(), workspace.id),
    adminRpc().call<{ runs_used: number }>("org_usage", { p_org: workspace.id }),
  ]);
  const supabase = await supabaseServer();
  const { data: sites } = await supabase
    .from("sites")
    .select("id, label, url, audit_runs(id, status, created_at, audit_results(skill, score)), schedules(cadence, enabled)")
    .eq("org_id", workspace.id)
    .is("archived_at", null)
    .order("created_at");

  const input: PortfolioSiteIn[] = (sites ?? []).map((s) => ({
    ...s, schedule: (Array.isArray(s.schedules) ? s.schedules[0] : s.schedules) ?? null,
  }));
  // Open critical issues on each site's latest finished audit.
  const latestDone = portfolioRows(input).map((r) => r.lastDoneRunId).filter((x): x is string => !!x);
  const criticalByRun: Record<string, number> = {};
  if (latestDone.length) {
    const { data: crit } = await supabase.from("findings").select("run_id")
      .in("run_id", latestDone).eq("severity", "critical").in("status", ["fail", "warn"]);
    for (const c of crit ?? []) criticalByRun[c.run_id] = (criticalByRun[c.run_id] ?? 0) + 1;
  }
  const all = portfolioRows(input, criticalByRun);
  const rows = filterRows(all, q);
  const attention = all.filter((r) => r.attention && r.attention !== "never").length;

  const blocked = ent.mode !== "full" ? messageFor(ent.reason) : null;
  const count = all.length;
  const atLimit = count >= ent.sites;
  const agency = workspace.kind === "agency";
  const used = Number((usage[0] as { runs_used?: number } | undefined)?.runs_used ?? usage[0] ?? 0);

  return (
    <>
      <AppHeader workspace={workspace.name} />
      <main className="mx-auto max-w-5xl px-6 py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-semibold">{agency ? "Client sites" : "Your sites"}</h1>
            <p className="mt-1 text-sm text-ink-muted">{count} of {ent.sites} site{ent.sites === 1 ? "" : "s"} on your plan</p>
          </div>
          {!blocked && !atLimit && count > 0 && <LinkButton href="/sites/new">Add a site</LinkButton>}
        </div>

        {blocked && <div className="mt-4"><Notice tone="critical" title={blocked.title} action={blocked.action}>{blocked.body}</Notice></div>}
        {!blocked && atLimit && count > 0 && (
          <div className="mt-4"><Notice title="All your sites are in use" action={{ label: "Get more sites", href: "/settings/plan" }}>Your plan includes {ent.sites} site{ent.sites === 1 ? "" : "s"}.</Notice></div>
        )}

        {count === 0 ? (
          <div className="mt-8 rounded-lg border border-dashed border-rule bg-surface p-10 text-center">
            <p className="font-serif text-xl">No sites yet</p>
            <p className="mx-auto mt-2 max-w-md text-ink-muted">
              {agency ? "Add a client's website to run its first audit. Each client site is tracked here with its scores and history." : "Add your website to run its first audit. It takes about a minute."}
            </p>
            {!blocked && <div className="mt-6"><LinkButton href="/sites/new">{agency ? "Add the first client site" : "Add your first site"}</LinkButton></div>}
          </div>
        ) : (
          <>
            <dl className="mt-6 grid grid-cols-3 divide-x divide-rule overflow-hidden rounded-lg border border-rule bg-surface text-sm">
              <div className="px-5 py-4"><dt className="text-ink-muted">Sites</dt><dd className="mt-1 font-serif text-2xl">{count}</dd></div>
              <div className="px-5 py-4"><dt className="text-ink-muted">Audits this month</dt><dd className="mt-1 font-serif text-2xl">{used} <span className="font-sans text-sm text-ink-muted">of {ent.runs_per_month}</span></dd></div>
              <div className="px-5 py-4"><dt className="text-ink-muted">Need attention</dt><dd className={`mt-1 font-serif text-2xl ${attention ? "text-critical" : ""}`}>{attention}</dd></div>
            </dl>

            {count > 5 && (
              <form className="mt-6 max-w-sm" role="search">
                <label className="sr-only" htmlFor="q">Find a site</label>
                <input id="q" name="q" defaultValue={q} placeholder="Find a site by name or address" className={inputClass} />
              </form>
            )}

            {rows.length === 0 ? (
              <p className="mt-6 text-sm text-ink-muted">No site matches “{q}”. <Link href="/sites" className="text-accent underline underline-offset-4">Show all</Link></p>
            ) : (
              <div className="mt-6 overflow-x-auto rounded-lg border border-rule bg-surface">
                <table className="w-full text-sm">
                  <caption className="sr-only">Sites, most in need of attention first</caption>
                  <thead className="bg-paper text-left text-ink-muted">
                    <tr>
                      <th className="px-4 py-3 font-medium">Site</th>
                      <th className="px-4 py-3 font-medium">Score</th>
                      <th className="px-4 py-3 font-medium">Critical</th>
                      <th className="px-4 py-3 font-medium">Last audit</th>
                      <th className="px-4 py-3 font-medium">Schedule</th>
                      <th className="px-4 py-3" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule">
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-3">
                          <Link href={`/sites/${r.id}`} className="font-medium hover:text-accent">{r.label}</Link>
                          <br /><span className="text-ink-muted">{r.url}</span>
                          {r.attention && <><br /><span className={r.attention === "never" ? "text-ink-muted" : "text-critical"}>{ATTENTION_TEXT[r.attention]}</span></>}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {r.score === null ? <span className="text-ink-muted">–</span> : <span className="font-serif text-lg">{Math.round(r.score)}</span>}
                          {r.change !== null && Math.round(r.change) !== 0 && <span className="ml-2 text-ink-muted">{signed(r.change)}</span>}
                        </td>
                        <td className="px-4 py-3">{r.lastDoneRunId ? (r.critical ? <span className="text-critical">{r.critical}</span> : "0") : <span className="text-ink-muted">–</span>}</td>
                        <td className="px-4 py-3 whitespace-nowrap">{r.lastRun ? when(r.lastRun.created_at) : <span className="text-ink-muted">Not yet</span>}{r.running && <><br /><span className="text-ink-muted">Running now</span></>}</td>
                        <td className="px-4 py-3">{r.schedule ?? <span className="text-ink-muted">Off</span>}</td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {r.running && r.lastRun
                            ? <Link href={`/runs/${r.lastRun.id}`} className="font-medium text-accent underline underline-offset-4">View progress</Link>
                            : r.lastDoneRunId && r.lastRun?.status === "done"
                              ? <Link href={`/runs/${r.lastDoneRunId}`} className="font-medium text-accent underline underline-offset-4">View results</Link>
                              : <Link href={`/sites/${r.id}/audit`} className="font-medium text-accent underline underline-offset-4">{r.lastRun ? "Run again" : "Run audit"}</Link>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </main>
    </>
  );
}
