import { SKILL_INFO } from "@/lib/runs";
import { SEVERITY_LABEL, type Priority } from "@/lib/results";

/** The five fixes that would improve the scores most. */
export function TopPriorities({ items }: { items: Priority[] }) {
  return (
    <section className="mt-10">
      <h2 className="text-2xl font-semibold">Fix these first</h2>
      {items.length === 0 ? (
        <p className="mt-3 text-ink-muted">Nothing left to fix from the checks that ran.</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-ink-muted">The {items.length} changes that would lift your scores the most, in order.</p>
          <ol className="mt-5 space-y-4">
            {items.map((p, i) => (
              <li key={`${p.skill}-${p.id}`} className={`rounded-lg border bg-surface p-5 ${p.severity === "critical" ? "border-critical/50" : "border-rule"}`}>
                <div className="flex items-baseline gap-4">
                  <span className="font-serif text-2xl text-ink-muted" aria-hidden>{i + 1}</span>
                  <div className="min-w-0">
                    <h3 className="font-medium">{p.title}</h3>
                    <p className="mt-0.5 text-sm text-ink-muted">
                      {SKILL_INFO[p.skill].short}
                      {" · "}
                      <span className={p.severity === "critical" ? "font-medium text-critical" : ""}>{SEVERITY_LABEL[p.severity]}</span>
                      {p.affected_count > 0 && ` · ${p.affected_count} page${p.affected_count === 1 ? "" : "s"}`}
                    </p>
                    {p.impact && <p className="mt-3 text-sm">{p.impact}</p>}
                    {p.recommendation && <p className="mt-2 text-sm"><span className="font-medium">What to do: </span>{p.recommendation}</p>}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
