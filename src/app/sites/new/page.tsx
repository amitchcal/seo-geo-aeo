import type { Metadata } from "next";
import { requireWorkspace } from "@/lib/workspace";
import { AppHeader } from "@/components/ui";
import { AddSiteForm } from "./form";

export const metadata: Metadata = { title: "Add a site" };

export default async function NewSitePage() {
  const { workspace } = await requireWorkspace();
  return (
    <>
      <AppHeader workspace={workspace.name} />
      <main className="mx-auto max-w-xl px-6 py-10">
        <h1 className="text-3xl font-semibold">Add a site</h1>
        <p className="mt-2 text-ink-muted">Enter the address people use to visit your website. We check it can be reached before saving.</p>
        <div className="mt-8"><AddSiteForm /></div>
      </main>
    </>
  );
}
