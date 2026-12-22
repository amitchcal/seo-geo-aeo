import Link from "next/link";
import { SKILL_INFO } from "@/lib/runs";
import type { Report } from "@/lib/results";

const href = (runId: string, kind: string, scope: string) => `/api/runs/${runId}/download?kind=${kind}&scope=${scope}`;

/** The main action after reading results: hand the fixes to a developer or a coding agent. */
export function Downloads({ runId, reports, exportsAllowed }: { runId: string; reports: Report[]; exportsAllowed: boolean }) {
  const scope = reports.length > 1 ? "all" : reports[0].audit.skill;
  return (
    <section className="mt-10 rounded-lg border border-rule bg-accent-soft p-6">
      <h2 className="text-2xl font-semibold">Get the fix plan</h2>
      <p className="mt-2 max-w-2xl text-sm">
        A step-by-step file your developer can follow. If you use Claude Code or Codex, open your website’s code and ask it to
        “follow FIXPLAN.md”: it makes each change on a separate branch for you to review.
      </p>
      <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3">
        <a href={href(runId, "fixplan", scope)} className="inline-flex items-center rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:bg-[#0b3c48]">
          {reports.length > 1 ? "Download all fixes" : "Download fix plan"}
        </a>
        {reports.length > 1 && reports.map((r) => (
          <a key={r.audit.skill} href={href(runId, "fixplan", r.audit.skill)} className="text-sm font-medium text-accent underline underline-offset-4">
            {SKILL_INFO[r.audit.skill].short} fixes only
          </a>
        ))}
      </div>
      <div className="mt-5 border-t border-rule pt-4 text-sm">
        {exportsAllowed ? (
          <p>
            Share the report:{" "}
            <a href={href(runId, "pdf", scope)} className="font-medium text-accent underline underline-offset-4">PDF</a>
            {" · "}
            <a href={href(runId, "report", scope)} className="font-medium text-accent underline underline-offset-4">Markdown</a>
          </p>
        ) : (
          <p className="text-ink-muted">
            PDF and Markdown reports are included in paid plans. <Link href="/settings/plan" className="font-medium text-accent underline underline-offset-4">See plans</Link>
          </p>
        )}
      </div>
    </section>
  );
}
