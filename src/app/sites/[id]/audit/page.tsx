import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { AppHeader, Notice } from "@/components/ui";
import { ChooseAuditsForm } from "./form";

export const metadata: Metadata = { title: "Choose audits" };

export default async function ChooseAuditsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ new?: string }> }) {
  const { workspace } = await requireWorkspace();
  const { id } = await params;
  const { new: isNew } = await searchParams;
  const supabase = await supabaseServer();
  const { data: site } = await supabase.from("sites").select("id, label, url").eq("id", id).eq("org_id", workspace.id).maybeSingle();
  if (!site) notFound();
  return (
    <>
      <AppHeader workspace={workspace.name} />
      <main className="mx-auto max-w-xl px-6 py-10">
        {isNew && <div className="mb-6"><Notice title="Site saved">{site.url} is ready to audit.</Notice></div>}
        <h1 className="text-3xl font-semibold">Audit {site.label}</h1>
        <p className="mt-2 text-ink-muted">Choose what to check. Most people run all three.</p>
        <div className="mt-8"><ChooseAuditsForm siteId={site.id} /></div>
      </main>
    </>
  );
}
