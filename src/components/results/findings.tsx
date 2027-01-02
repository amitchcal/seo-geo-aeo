import Link from "next/link";
import { SKILL_INFO } from "@/lib/runs";
import { fixPrompt } from "@/lib/fix-prompt";
import { MARK_LABEL } from "@/lib/marks";
import { CopyButton } from "./copy-button";
import { MarkControls } from "./mark-controls";
import { categoryLabel, groupFindings, isOpen, NOT_ASSESSED_LABEL, SEVERITY_LABEL, type Finding, type Report } from "@/lib/results";

function FindingItem({ f, siteUrl, runId }: { f: Finding; siteUrl: string; runId: string }) {
  const open = isOpen(f);
  return (
    <details className="group border-t border-rule first:border-t-0">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-3 hover:bg-paper">
        <span className="min-w-0">
          <span className="font-medium">{f.title}</span>
          {open && f.affected_count > 0 && <span className="text-sm text-ink-muted"> · {f.affected_count} page{f.affected_count === 1 ? "" : "s"}</span>}
        </span>
        <span className={`shrink-0 text-sm ${f.severity === "critical" ? "font-medium text-critical" : "text-ink-muted"}`}>
          {open ? SEVERITY_LABEL[f.severity] : f.mark ? MARK_LABEL[f.mark.kind] : f.status === "pass" ? "Passed" : "Not checked"}
          <span aria-hidden className="ml-2 inline-block transition-transform group-open:rotate-90">›</span>
        </span>
      </summary>
      <div className="space-y-3 px-5 pb-5 text-sm">
        {f.impact && <p><span className="font-medium">Why it matters: </span>{f.impact}</p>}
        {f.recommendation && <p><span className="font-medium">What to do: </span>{f.recommendation}</p>}
        {f.status === "not_assessed" && (
          <p className="text-ink-muted">{NOT_ASSESSED_LABEL[f.not_assessed_reason?.code ?? ""] ?? "We couldn't check this in this run."}</p>
        )}
        {f.fix?.files && f.fix.files.length > 0 && <p className="text-ink-muted">Files: {f.fix.files.join(", ")}</p>}
        {open && f.affected_urls.length > 0 && (
          <div>
            <p className="font-medium">Pages affected</p>
            <ul className="mt-1 space-y-0.5 text-ink-muted">
              {f.affected_urls.slice(0, 10).map((u) => <li key={u} className="truncate">{u}</li>)}
            </ul>
            {f.affected_count > 10 && <p className="mt-1 text-ink-muted">and {f.affected_count - 10} more in the fix plan.</p>}
          </div>
        )}
        {f.mark?.note && <p><span className="font-medium">Your note: </span>{f.mark.note}</p>}
        {f.markOutgrown && <p className="text-ink-muted">You marked this earlier as {f.markOutgrown === "accepted" ? "accepted" : "a false alarm"}. It is more serious or on more pages now, so it is back on the list.</p>}
        {open && <CopyButton text={fixPrompt(f, siteUrl)} label="Copy fix instructions" />}
        {(open || f.mark) && <MarkControls runId={runId} checkId={f.id} marked={!!f.mark} />}
      </div>
    </details>
  );
}

/** All findings of one audit at a time; the audit is chosen with plain links (works without JavaScript). */
export function FindingsByAudit({ reports, active, runId, siteUrl }: { reports: Report[]; active: string; runId: string; siteUrl: string }) {
  const current = reports.find((r) => r.audit.skill === active) ?? reports[0];
  const groups = groupFindings(current);
  return (
    <section className="mt-12">
      <h2 className="text-2xl font-semibold">Every check</h2>
      {reports.length > 1 && (
        <nav aria-label="Choose an audit" className="mt-4 flex gap-1 border-b border-rule">
          {reports.map((r) => {
            const on = r.audit.skill === current.audit.skill;
            return (
              <Link key={r.audit.skill} href={`/runs/${runId}?audit=${r.audit.skill}#checks`} scroll={false} aria-current={on ? "page" : undefined}
                className={`-mb-px border-b-2 px-4 py-2 text-sm ${on ? "border-accent font-medium text-ink" : "border-transparent text-ink-muted hover:text-ink"}`}>
                {SKILL_INFO[r.audit.skill].short}
              </Link>
            );
          })}
        </nav>
      )}
      <div id="checks" className="mt-6 space-y-6">
        {groups.map((g) => (
          <div key={g.category}>
            <h3 className="font-serif text-lg font-semibold">{categoryLabel(g.category)}</h3>
            <p className="text-sm text-ink-muted">
              {g.open.length} to fix · {g.passed.length} passed{g.marked.length ? ` · ${g.marked.length} accepted or false alarm` : ""}{g.notAssessed.length ? ` · ${g.notAssessed.length} not checked` : ""}
            </p>
            <div className="mt-2 overflow-hidden rounded-lg border border-rule bg-surface">
              {[...g.open, ...g.marked, ...g.notAssessed, ...g.passed].map((f) => <FindingItem key={f.id} f={f} siteUrl={siteUrl} runId={runId} />)}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
