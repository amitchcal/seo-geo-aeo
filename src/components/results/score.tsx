import { scoreBand } from "@/lib/results";

const toneClass = { good: "text-accent", fair: "text-ink", poor: "text-critical", none: "text-ink-muted" } as const;

/** A score with its plain-word band. Burnt orange only for a weak score. */
export function Score({ value, size = "md", partial = false }: { value: number | null; size?: "md" | "lg"; partial?: boolean }) {
  const band = scoreBand(value);
  return (
    <div>
      <p className={`font-serif font-semibold leading-none ${size === "lg" ? "text-6xl" : "text-3xl"} ${toneClass[band.tone]}`}>
        {value === null ? "–" : Math.round(value)}
        {value !== null && <span className="ml-1 font-sans text-base font-normal text-ink-muted">/ 100</span>}
      </p>
      <p className="mt-2 text-sm text-ink-muted">{band.label}{partial && value !== null && <span className="text-ink"> · Partial</span>}</p>
    </div>
  );
}
