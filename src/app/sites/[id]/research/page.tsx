import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { AppHeader, Notice } from "@/components/ui";
import { AutoRefresh } from "@/components/results/auto-refresh";
import { ResearchView } from "@/components/research";
import { RESEARCH_MESSAGES, type ResearchInputs, type ResearchReport } from "@/lib/research";
import { ResearchForm } from "./form";

export const metadata: Metadata = { title: "Market research" };

const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

export default async function ResearchPage({ params }: { params: Promise<{ id: string }> }) {
  const { workspace } = await requireWorkspace();
  const { id } = await params;
  const supabase = await supabaseServer();
  const { data: site } = await supabase.from("sites").select("id, label, url").eq("id", id).eq("org_id", workspace.id).maybeSingle();
  if (!site) notFound();
  const read = () => supabase.from("research_reports").select("id, status, error_code, inputs, report, created_at").eq("site_id", site.id).order("created_at", { ascending: false }).limit(1);
  const [newest, finished] = await Promise.all([read(), read().eq("status", "done")]);
  const latest = newest.data?.[0];
  const done = finished.data?.[0];
  const busy = latest?.status === "queued" || latest?.status === "running";
  const last = latest?.inputs as ResearchInputs | undefined;

  return (
    <>
      <AppHeader />
      <main className="mx-auto max-w-5xl px-6 py-10">
        <p className="text-sm text-ink-muted"><Link href={`/sites/${site.id}`} className="hover:text-accent">{site.label}</Link></p>
        <h1 className="mt-1 text-3xl font-semibold">Market research</h1>
        <p className="mt-2 max-w-2xl text-ink-muted">Asks an AI assistant what your customers would ask, compares your pages with rivals, and suggests what to write next.</p>

        {busy ? (
          <div className="mt-8"><AutoRefresh /><Notice title="Research is running">Reading the websites and asking the questions. This page updates by itself, and you can leave it.</Notice></div>
        ) : (
          <>
            {latest?.status === "failed" && <div className="mt-8"><Notice tone="critical" title="The last research didn't finish">{RESEARCH_MESSAGES[latest.error_code ?? ""] ?? "Something went wrong. Please try again."}</Notice></div>}
            <details className="mt-8 rounded-lg border border-rule bg-surface p-6" open={!done}>
              <summary className="cursor-pointer font-medium">{done ? "Run it again" : "Tell us about the business"}</summary>
              <div className="mt-5">
                <ResearchForm siteId={site.id} initial={{ brand: last?.brand ?? "", offer: last?.offer ?? "", market: last?.market ?? "India", rivals: last?.rivals.join(", ") ?? "" }} />
              </div>
            </details>
          </>
        )}
        {done && <ResearchView report={done.report as ResearchReport} date={longDate(done.created_at)} />}
      </main>
    </>
  );
}
