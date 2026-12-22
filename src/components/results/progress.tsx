import { PROGRESS_STEPS, progressState } from "@/lib/results";
import { AutoRefresh } from "./auto-refresh";

/** Real stages of a running audit, from the run's status and its latest event. */
export function RunProgress({ status, latest, pages }: { status: string; latest?: string; pages?: number }) {
  const { step } = progressState(status);
  return (
    <section aria-live="polite" className="mt-8 rounded-lg border border-rule bg-surface p-6">
      <AutoRefresh />
      <ol className="space-y-4">
        {PROGRESS_STEPS.map((s, i) => {
          const state = i < step ? "done" : i === step ? "now" : "later";
          return (
            <li key={s.status} className="flex items-start gap-3">
              <span
                aria-hidden
                className={`mt-1 inline-block h-3 w-3 shrink-0 rounded-full border-2 ${
                  state === "done" ? "border-accent bg-accent" : state === "now" ? "animate-pulse border-accent bg-accent-soft" : "border-rule bg-surface"
                }`}
              />
              <div>
                <p className={state === "later" ? "text-ink-muted" : "font-medium"}>
                  {s.label}
                  <span className="sr-only"> ({state === "done" ? "finished" : state === "now" ? "in progress" : "not started"})</span>
                </p>
                {state === "now" && latest && latest !== s.label && <p className="text-sm text-ink-muted">{latest}</p>}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="mt-6 text-sm text-ink-muted">
        Most audits take 3 to 10 minutes{pages ? `; your plan reads up to ${pages} pages` : ""}. You can leave this page; the results will be here when you come back.
      </p>
    </section>
  );
}
