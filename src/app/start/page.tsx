import type { Metadata } from "next";
import Link from "next/link";
import { requireWorkspace } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { AppHeader } from "@/components/ui";
import { QuickAuditForm } from "./form";

export const metadata: Metadata = { title: "Audit a website" };

const STATUS: Record<string, string> = { queued: "Waiting to start", crawling: "Reading pages", analyzing: "Reviewing", scoring: "Scoring", saving: "Saving", done: "Finished", failed: "Didn't finish" };
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** The owner's home: one box to audit any site, and the latest audits below it. */
export default async function StartPage() {
  const { workspace } = await requireWorkspace();
  const supabase = await supabaseServer();
  const { data: runs } = await supabase.from("audit_runs")
    .select("id, status, created_at, sites(label, url)")
    .eq("org_id", workspace.id).order("created_at", { ascending: false }).limit(10);

  return (
    <>
      <AppHeader />
      <main className="mx-auto max-w-2xl px-6 py-12">
        <h1 className="text-3xl font-semibold">Audit a website</h1>
        <p className="mt-2 text-ink-muted">Enter any public website address. You get scores, the issues found and a fix plan.</p>
        <div className="mt-8"><QuickAuditForm /></div>

        {runs && runs.length > 0 && (
          <section className="mt-12">
            <h2 className="text-lg font-semibold">Recent audits</h2>
            <ul className="mt-3 divide-y divide-rule rounded-lg border border-rule bg-surface text-sm">
              {runs.map((r) => {
                const site = (Array.isArray(r.sites) ? r.sites[0] : r.sites) as { label: string; url: string } | null;
                return (
                  <li key={r.id} className="flex items-center justify-between gap-4 px-4 py-3">
                    <span><span className="font-medium">{site?.label ?? "Site"}</span><br /><span className="text-ink-muted">{when(r.created_at)} · {STATUS[r.status] ?? r.status}</span></span>
                    <Link href={`/runs/${r.id}`} className="font-medium text-accent underline underline-offset-4">{r.status === "done" ? "View results" : "Open"}</Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </main>
    </>
  );
}
