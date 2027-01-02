import { SKILL_INFO } from "@/lib/runs";
import { changeSummary, coverageNote, coverageOf, isOpen, isPartial, openCount, overallScore, type Report } from "@/lib/results";
import { Score } from "./score";

/** Readiness: the overall score beside each audit. Visibility has its own panel and is never averaged in. */
export function ResultsOverview({ reports }: { reports: Report[] }) {
  const overall = overallScore(reports);
  return (
    <section className="mt-8 grid gap-0 overflow-hidden rounded-lg border border-rule bg-surface md:grid-cols-[1fr_2fr]">
      <div className="border-b border-rule p-6 md:border-b-0 md:border-r">
        <h2 className="text-sm font-medium text-ink-muted">Readiness</h2>
        <div className="mt-3"><Score value={overall} size="lg" partial={isPartial(reports)} /></div>
        <p className="mt-4 text-sm text-ink-muted">
          Average of the {reports.length === 1 ? "audit" : `${reports.length} audits`} below. It shows how well your pages are
          prepared for search engines and AI assistants. It does not show whether they mention you; that is Visibility, below.
        </p>
      </div>
      <ul className="divide-y divide-rule">
        {reports.map((r) => {
          const info = SKILL_INFO[r.audit.skill];
          const change = changeSummary(r);
          const open = openCount(r);
          const note = coverageNote(r);
          const critical = r.findings.filter((f) => isOpen(f) && f.severity === "critical").length;
          const marked = r.findings.filter((f) => f.mark).length;
          return (
            <li key={r.audit.skill} className="flex items-start gap-6 p-5">
              <div className="w-20 shrink-0"><Score value={r.score.overall} partial={coverageOf(r).partial} /></div>
              <div className="min-w-0">
                <h3 className="font-medium">{info.short} <span className="font-normal text-ink-muted">· {info.name}</span></h3>
                <p className="mt-1 text-sm">{r.summary.headline}</p>
                <p className="mt-2 text-sm text-ink-muted">
                  {open === 0 ? "No open issues" : `${open} issue${open === 1 ? "" : "s"} to fix`}
                  {critical > 0 && <span className="text-critical"> · {critical} critical</span>}
                  {marked > 0 && <> · {marked} accepted or false alarm</>}
                  {change && (
                    <> · Since last audit: {change.fixed} fixed, {change.added} new
                      {change.scoreChange !== null && change.scoreChange !== 0 && <> ({change.scoreChange > 0 ? "+" : ""}{change.scoreChange.toFixed(1)} points)</>}
                    </>
                  )}
                </p>
                {note && <p className="mt-1 text-sm text-ink-muted">{note}</p>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
