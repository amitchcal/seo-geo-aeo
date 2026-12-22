"use client";
import { useActionState } from "react";
import { saveScheduleAction, type ScheduleState } from "../actions";
import { SKILL_INFO } from "@/lib/runs";
import { Button, inputClass, Notice } from "@/components/ui";

const REASONS: Record<string, string> = {
  schedule_not_in_plan: "Scheduled audits aren't part of your current plan.",
  cadence_not_in_plan: "Your plan includes monthly scheduled audits. Weekly needs a larger plan.",
  invalid_skills: "Pick which audits to run.",
  unknown_site: "This site was removed.",
};

const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export interface ScheduleView { cadence: "weekly" | "monthly"; skills: string[]; notifyMe: boolean; nextRunAt: string; enabled: boolean }

/** One small form: how often, which audits, and whether I get the email. */
export function ScheduleForm({ siteId, allowed, current }: { siteId: string; allowed: "none" | "monthly" | "weekly"; current: ScheduleView | null }) {
  const [state, action, pending] = useActionState<ScheduleState | null, FormData>(saveScheduleAction.bind(null, siteId), null);
  const audits = current && current.skills.length === 1 ? current.skills[0] : "all";
  return (
    <form action={action} className="space-y-4">
      {state?.reason && <Notice tone="critical" title="Schedule not saved">{REASONS[state.reason] ?? "Something went wrong. Please try again."}</Notice>}
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="block text-sm">
          <span className="mb-1 block font-medium">How often</span>
          <select name="cadence" defaultValue={current?.enabled ? current.cadence : "off"} className={inputClass}>
            <option value="off">Off</option>
            {allowed === "weekly" && <option value="weekly">Every week</option>}
            <option value="monthly">Every month</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">Audits</span>
          <select name="audits" defaultValue={audits} className={inputClass}>
            <option value="all">All three</option>
            {(["seo-audit", "aeo-audit", "geo-audit"] as const).map((k) => <option key={k} value={k}>{SKILL_INFO[k].short} only</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 self-end pb-3 text-sm">
          <input type="checkbox" name="notify" defaultChecked={current ? current.notifyMe : true} className="accent-[var(--accent)]" />
          Email me a summary
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" variant="quiet" disabled={pending}>{pending ? "Saving…" : "Save schedule"}</Button>
        <p className="text-sm text-ink-muted" aria-live="polite">
          {state?.ok
            ? state.nextRunAt ? `Saved. Next audit on ${day(state.nextRunAt)}.` : "Saved. Scheduled audits are off."
            : current?.enabled ? `Next audit on ${day(current.nextRunAt)}. Each one counts as one audit.` : "Each scheduled audit counts as one audit."}
        </p>
      </div>
    </form>
  );
}
