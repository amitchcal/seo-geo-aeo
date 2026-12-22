import { SKILL_INFO } from "@/lib/runs";
import { changeSummary, openCount, overallScore, type Report } from "@/lib/results";
import { Score } from "./score";

/** Overall score beside the three audits, read as one panel rather than a grid of cards. */
export function ResultsOverview({ reports }: { reports: Report[] }) {
  const overall = overallScore(reports);
  return (
    <section className="mt-8 grid gap-0 overflow-hidden rounded-lg border border-rule bg-surface md:grid-cols-[1fr_2fr]">
      <div className="border-b border-rule p-6 md:border-b-0 md:border-r">
        <h2 className="text-sm font-medium text-ink-muted">Overall</h2>
        <div className="mt-3"><Score value={overall} size="lg" /></div>
        <p className="mt-4 text-sm text-ink-muted">
          Average of the {reports.length === 1 ? "audit" : `${reports.length} audits`} below. Scores measure how readable and
          trustworthy your site is to search engines and AI; no audit can promise rankings or mentions.
        </p>
      </div>
      <ul className="divide-y divide-rule">
        {reports.map((r) => {
          const info = SKILL_INFO[r.audit.skill];
          const change = changeSummary(r);
          const open = openCount(r);
          return (
            <li key={r.audit.skill} className="flex items-start gap-6 p-5">
              <div className="w-20 shrink-0"><Score value={r.score.overall} /></div>
              <div className="min-w-0">
                <h3 className="font-medium">{info.short} <span className="font-normal text-ink-muted">· {info.name}</span></h3>
                <p className="mt-1 text-sm">{r.summary.headline}</p>
                <p className="mt-2 text-sm text-ink-muted">
                  {open === 0 ? "No open issues" : `${open} issue${open === 1 ? "" : "s"} to fix`}
                  {r.summary.counts.critical > 0 && <span className="text-critical"> · {r.summary.counts.critical} critical</span>}
                  {change && (
                    <> · Since last audit: {change.fixed} fixed, {change.added} new
                      {change.scoreChange !== null && change.scoreChange !== 0 && <> ({change.scoreChange > 0 ? "+" : ""}{change.scoreChange.toFixed(1)} points)</>}
                    </>
                  )}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
