"use client";
import { useActionState } from "react";
import { startRunAction } from "../../actions";
import { SKILL_INFO } from "@/lib/runs";
import { messageFor } from "@/lib/licensing/messages";
import { Button, Notice } from "@/components/ui";

const OPTIONS = [
  { value: "all", title: "All three (recommended)", line: "SEO, AEO and GEO together. Counts as one audit." },
  ...(["seo-audit", "aeo-audit", "geo-audit"] as const).map((k) => ({ value: k, title: `${SKILL_INFO[k].short} only`, line: SKILL_INFO[k].line })),
];

export function ChooseAuditsForm({ siteId }: { siteId: string }) {
  const [state, action, pending] = useActionState(startRunAction.bind(null, siteId), null);
  const msg = state?.reason
    ? state.reason === "site_busy"
      ? { title: "An audit of this site is already running", body: "Open it from your sites list to watch its progress.", action: { label: "Back to sites", href: "/sites" } }
      : messageFor(state.reason, { used: state.used, limit: state.limit, resetsAt: state.resetsAt })
    : null;
  return (
    <form action={action} className="space-y-6">
      {msg && <Notice tone="critical" title={msg.title} action={msg.action}>{msg.body}</Notice>}
      <fieldset className="space-y-2">
        <legend className="sr-only">Audits to run</legend>
        {OPTIONS.map((o, i) => (
          <label key={o.value} className="flex items-start gap-3 rounded-md border border-rule bg-surface p-4">
            <input type="radio" name="audits" value={o.value} defaultChecked={i === 0} className="mt-1 accent-[var(--accent)]" />
            <span><span className="block font-medium">{o.title}</span><span className="text-sm text-ink-muted">{o.line}</span></span>
          </label>
        ))}
      </fieldset>
      <p className="text-sm text-ink-muted">An audit usually takes 3 to 10 minutes. You can leave this page; we&apos;ll keep working.</p>
      <Button type="submit" disabled={pending} className="w-full">{pending ? "Starting…" : "Run audit"}</Button>
    </form>
  );
}
