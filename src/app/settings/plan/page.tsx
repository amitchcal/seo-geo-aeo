import type { Metadata } from "next";
import { requireWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";
import { getEntitlement } from "@/lib/licensing/entitlements";
import { messageFor } from "@/lib/licensing/messages";
import { REDEEM_MESSAGES } from "@/lib/licensing/redeem";
import { SUPPORT_EMAIL } from "@/lib/config";
import { redeemAction } from "./actions";
import { AppHeader, Button, Field, Notice, inputClass } from "@/components/ui";

export const metadata: Metadata = { title: "Plan and usage" };

const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");

// No checkout here: plans come from a license key, an admin, or the parent product.
export default async function PlanPage({ searchParams }: { searchParams: Promise<{ redeemed?: string; error?: string }> }) {
  const { workspace } = await requireWorkspace();
  const sp = await searchParams;
  const ent = await getEntitlement(adminRpc(), workspace.id);

  const supabase = await supabaseServer();
  const [{ data: plans }, { data: usage }] = await Promise.all([
    supabase.from("plans").select("*").eq("assignable", true).order("sort_order"),
    supabase.from("usage_periods").select("runs_used, runs_reserved")
      .eq("org_id", workspace.id).eq("period_start", ent.window_start ?? "1970-01-01").maybeSingle(),
  ]);
  const used = (usage?.runs_used ?? 0) + (usage?.runs_reserved ?? 0);
  const planName = ent.plan_code === "trial" ? "Free trial" : plans?.find((p) => p.code === ent.plan_code)?.name ?? "No plan";
  const status = ent.mode === "full" ? null : messageFor(ent.reason, { planName });
  const managed = ent.source === "parent";
  const canManage = workspace.role !== "member" && !managed;

  return (
    <>
      <AppHeader workspace={workspace.name} />
      <main className="mx-auto max-w-5xl space-y-10 px-6 py-10">
        <section>
          <h1 className="text-3xl font-semibold">Plan and usage</h1>
          {sp.redeemed && <div className="mt-4"><Notice title="License key applied">Your plan is active. You can start audits now.</Notice></div>}
          {status && <div className="mt-4"><Notice tone="critical" title={status.title} action={status.action}>{status.body}</Notice></div>}
        </section>

        <section className="rounded-lg border border-rule bg-surface p-6">
          <h2 className="text-xl font-semibold">{planName}</h2>
          {managed && <p className="mt-1 text-sm text-ink-muted">Managed by your main account. To change it, contact your account manager.</p>}
          <table className="mt-4 w-full text-sm">
            <tbody className="divide-y divide-rule">
              <tr><td className="py-2 text-ink-muted">Audits this month</td><td className="py-2 text-right font-medium">{used} of {ent.runs_per_month}</td></tr>
              <tr><td className="py-2 text-ink-muted">Sites</td><td className="py-2 text-right font-medium">Up to {ent.sites}</td></tr>
              <tr><td className="py-2 text-ink-muted">Pages checked per audit</td><td className="py-2 text-right font-medium">Up to {ent.pages_per_run}</td></tr>
              <tr><td className="py-2 text-ink-muted">{ent.plan_code === "trial" ? "Trial ends" : "Audits reset"}</td><td className="py-2 text-right font-medium">{date(ent.window_end)}</td></tr>
            </tbody>
          </table>
        </section>

        <section>
          <h2 className="text-xl font-semibold">Plans</h2>
          <p className="mt-1 text-sm text-ink-muted">One audit checks one site for SEO, AEO, GEO and website quality together.</p>
          <table className="mt-4 w-full border-collapse overflow-hidden rounded-lg border border-rule bg-surface text-sm">
            <thead className="bg-paper text-left text-ink-muted">
              <tr>
                <th className="px-4 py-3 font-medium">Plan</th><th className="px-4 py-3 font-medium">Sites</th>
                <th className="px-4 py-3 font-medium">Audits a month</th><th className="px-4 py-3 font-medium">Pages per audit</th>
                <th className="px-4 py-3 font-medium">Scheduled audits</th><th className="px-4 py-3 font-medium">Team seats</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {plans?.map((p) => (
                <tr key={p.code} className={p.code === ent.plan_code ? "bg-accent-soft" : ""}>
                  <td className="px-4 py-3 font-medium">{p.name}{p.code === ent.plan_code && <span className="ml-2 text-xs text-ink-muted">current</span>}</td>
                  <td className="px-4 py-3">{p.sites}</td><td className="px-4 py-3">{p.runs_per_month}</td>
                  <td className="px-4 py-3">{p.pages_per_run}</td><td className="px-4 py-3 capitalize">{p.schedule_cadence}</td>
                  <td className="px-4 py-3">{p.seats}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-muted">
            Need a larger plan? <a className="text-accent underline underline-offset-4" href={`mailto:${SUPPORT_EMAIL}?subject=Plan%20change`}>Contact us</a>.
          </p>
        </section>

        {canManage && (
          <section className="max-w-md">
            <h2 className="text-xl font-semibold">Have a license key?</h2>
            <form action={redeemAction} className="mt-4 space-y-3">
              {sp.error && <p className="text-sm text-critical">{REDEEM_MESSAGES[sp.error] ?? "That key didn't work. Please try again."}</p>}
              <Field label="License key" hint="It looks like AUD-XXXX-XXXX-XXXX-XXXX.">
                <input name="key" required autoComplete="off" className={`${inputClass} font-mono uppercase`} />
              </Field>
              <Button type="submit">Apply key</Button>
            </form>
          </section>
        )}
      </main>
    </>
  );
}
