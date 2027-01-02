import type { ReactNode } from "react";
import { LinkButton } from "@/components/ui";
import { visibility, type ResearchReport } from "@/lib/research";

const Row = ({ label, value, note }: { label: string; value: string | null; note: string }) => (
  <li className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-5 py-4">
    <span className="min-w-0"><span className="font-medium">{label}</span><span className="block text-sm text-ink-muted">{note}</span></span>
    <span className={value ? "font-serif text-xl" : "text-sm text-ink-muted"}>{value ?? "Not measured"}</span>
  </li>
);

/** What assistants actually said, kept apart from the readiness score. Anything untested says so. */
export function VisibilityPanel({ report, date, siteId }: { report: ResearchReport | null; date: string | null; siteId: string }) {
  const v = report ? visibility(report) : null;
  const of = (n: number, total: number) => `${n} of ${total}`;
  const intro: ReactNode = report && v
    ? <>Tested {date} with {report.assistant}: {v.questions} buyer questions, {v.answers} answers. The questions never name your business.</>
    : <>Not tested yet, so a high readiness score says nothing about whether AI assistants mention you.</>;
  return (
    <section className="mt-6 overflow-hidden rounded-lg border border-rule bg-surface">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-rule p-5">
        <div className="max-w-2xl"><h2 className="text-sm font-medium text-ink-muted">Visibility</h2><p className="mt-2 text-sm">{intro}</p></div>
        <LinkButton href={`/sites/${siteId}/research`} variant="quiet">{report ? "See the answers" : "Run the visibility test"}</LinkButton>
      </div>
      <ul className="divide-y divide-rule">
        <Row label="Found by name" value={v?.byName ? of(v.byName.found, v.byName.answered) : null} note="Your website was a source when asked about you by name" />
        <Row label="Named" value={v ? of(v.named, v.answers) : null} note="Answers to buyer questions that mention your business" />
        <Row label="Used as a source" value={v && v.cited !== null ? of(v.cited, v.answers) : null} note="Answers to buyer questions that link to your website" />
        <Row label="Google search results" value={null} note="Needs Google Search Console" />
      </ul>
    </section>
  );
}
