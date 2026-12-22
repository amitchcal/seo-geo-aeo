import { SKILL_INFO } from "@/lib/runs";
import type { ComparisonDetail, ChangeItem } from "@/lib/results";

function List({ items, empty, render, flag = true }: { items: ChangeItem[]; empty: string; render?: (i: ChangeItem) => string; flag?: boolean }) {
  if (!items.length) return <p className="text-sm text-ink-muted">{empty}</p>;
  return (
    <ul className="space-y-1 text-sm">
      {items.slice(0, 8).map((i) => (
        <li key={i.id} className={flag && i.severity === "critical" ? "text-critical" : ""}>
          {i.title}{render ? <span className="text-ink-muted">{render(i)}</span> : null}
        </li>
      ))}
      {items.length > 8 && <li className="text-ink-muted">and {items.length - 8} more</li>}
    </ul>
  );
}

const pages = (i: ChangeItem) =>
  i.before !== undefined && i.after !== undefined && i.before !== i.after ? ` · ${i.before} → ${i.after} pages` : "";

/** Before and after for a re-audit: what got fixed, what is still open, what is new. */
export function WhatChanged({ details, previousLabel, previousDate }: { details: ComparisonDetail[]; previousLabel: string; previousDate: string }) {
  const fixed = details.reduce((n, d) => n + d.fixed.length, 0);
  const open = details.reduce((n, d) => n + d.stillOpen.length, 0);
  const added = details.reduce((n, d) => n + d.added.length, 0);
  return (
    <section className="mt-10">
      <h2 className="text-2xl font-semibold">Since your last audit</h2>
      <p className="mt-1 text-sm text-ink-muted">Compared with {previousLabel} on {previousDate}. An issue counts as fixed only when the same check no longer finds it.</p>
      <dl className="mt-5 grid grid-cols-3 overflow-hidden rounded-lg border border-rule bg-surface text-center">
        <div className="p-4"><dt className="text-sm text-ink-muted">Fixed</dt><dd className="font-serif text-3xl text-accent">{fixed}</dd></div>
        <div className="border-x border-rule p-4"><dt className="text-sm text-ink-muted">Still open</dt><dd className="font-serif text-3xl">{open}</dd></div>
        <div className="p-4"><dt className="text-sm text-ink-muted">New</dt><dd className={`font-serif text-3xl ${added ? "text-critical" : ""}`}>{added}</dd></div>
      </dl>
      <div className="mt-6 space-y-3">
        {details.map((d) => (
          <details key={d.skill} className="rounded-lg border border-rule bg-surface" open={details.length === 1}>
            <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-2 px-5 py-3 hover:bg-paper">
              <span className="font-medium">{SKILL_INFO[d.skill].short} · {SKILL_INFO[d.skill].name}</span>
              <span className="text-sm text-ink-muted">
                {d.previousScore !== null && d.score !== null ? `${Math.round(d.previousScore)} → ${Math.round(d.score)}` : ""}
                {d.scoreChange !== null && d.scoreChange !== 0 ? ` (${d.scoreChange > 0 ? "+" : ""}${d.scoreChange.toFixed(1)})` : ""}
                {` · ${d.fixed.length} fixed, ${d.added.length} new`}
              </span>
            </summary>
            <div className="grid gap-6 px-5 pb-5 md:grid-cols-3">
              <div><h3 className="mb-2 text-sm font-medium">Fixed</h3><List items={d.fixed} empty="Nothing fixed yet." flag={false} /></div>
              <div><h3 className="mb-2 text-sm font-medium">Still open</h3><List items={d.stillOpen} empty="Nothing left over." render={pages} /></div>
              <div><h3 className="mb-2 text-sm font-medium">New</h3><List items={d.added} empty="No new issues." render={(i) => (i.regressed ? " · was passing" : "")} /></div>
            </div>
            {d.notComparable > 0 && <p className="px-5 pb-4 text-xs text-ink-muted">{d.notComparable} check{d.notComparable === 1 ? "" : "s"} couldn’t be compared (not checked in one of the runs).</p>}
          </details>
        ))}
      </div>
    </section>
  );
}
