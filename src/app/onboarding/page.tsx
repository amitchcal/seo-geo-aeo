import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/supabase/server";
import { currentWorkspace } from "@/lib/workspace";
import { createWorkspaceAction } from "./actions";
import { Button, Field, inputClass } from "@/components/ui";

export const metadata: Metadata = { title: "Set up your workspace" };

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (!(await currentUser())) redirect("/login");
  if (await currentWorkspace()) redirect("/sites");
  const { error } = await searchParams;
  return (
    <main className="mx-auto max-w-md px-6 py-20">
      <h1 className="text-3xl font-semibold">Set up your workspace</h1>
      <p className="mt-3 text-ink-muted">Your free trial starts now: 7 days, one site, one full audit. No card needed.</p>
      <form action={createWorkspaceAction} className="mt-8 space-y-6">
        {error && <p className="text-sm text-critical">Please give your workspace a name.</p>}
        <Field label="Business or agency name">
          <input name="name" required maxLength={120} className={inputClass} placeholder="Acme Interiors" />
        </Field>
        <fieldset>
          <legend className="text-sm font-medium">Who are the audits for?</legend>
          <div className="mt-2 space-y-2">
            <label className="flex items-start gap-3 rounded-md border border-rule bg-surface p-3">
              <input type="radio" name="kind" value="business" defaultChecked className="mt-1 accent-[var(--accent)]" />
              <span><span className="block font-medium">My own business</span><span className="text-sm text-ink-muted">One or a few websites you run yourself.</span></span>
            </label>
            <label className="flex items-start gap-3 rounded-md border border-rule bg-surface p-3">
              <input type="radio" name="kind" value="agency" className="mt-1 accent-[var(--accent)]" />
              <span><span className="block font-medium">Clients, as an agency</span><span className="text-sm text-ink-muted">Several client sites in one dashboard.</span></span>
            </label>
          </div>
        </fieldset>
        <Field label="Country" hint="Used for dates and formats in your reports.">
          <select name="country" defaultValue="IN" className={inputClass}>
            <option value="IN">India</option>
            <option value="US">United States</option>
            <option value="GB">United Kingdom</option>
            <option value="AE">United Arab Emirates</option>
            <option value="SG">Singapore</option>
            <option value="AU">Australia</option>
            <option value="CA">Canada</option>
          </select>
        </Field>
        <Button type="submit" className="w-full">Start free trial</Button>
      </form>
    </main>
  );
}
