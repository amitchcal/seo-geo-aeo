import { SKILL_ORDER, type SkillName } from "@/lib/results";

// The sites overview (the agency dashboard): one row per site with its latest score,
// the change since the audit before, open critical issues, and whether it needs attention.

export interface PortfolioRunIn { id: string; status: string; created_at: string; audit_results: { skill: string; score: number | string | null }[] | null }
export interface PortfolioSiteIn { id: string; label: string; url: string; audit_runs: PortfolioRunIn[] | null; schedule?: { cadence: string; enabled: boolean } | null }

export type Attention = "failed" | "critical" | "weak" | "never" | null;

export interface PortfolioRow {
  id: string; label: string; url: string;
  score: number | null; change: number | null;
  lastRun: { id: string; status: string; created_at: string } | null;
  lastDoneRunId: string | null;
  critical: number;
  running: boolean;
  schedule: string | null;
  attention: Attention;
}

const ATTENTION_ORDER: Attention[] = ["failed", "critical", "weak", "never", null];

function runScore(r: PortfolioRunIn): number | null {
  const vals = (r.audit_results ?? [])
    .filter((x) => (SKILL_ORDER as string[]).includes(x.skill as SkillName))
    .map((x) => (x.score === null ? null : Number(x.score)))
    .filter((v): v is number => v !== null && !Number.isNaN(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

/** criticalByRun: open critical findings per run id (from the findings table). */
export function portfolioRows(sites: PortfolioSiteIn[], criticalByRun: Record<string, number> = {}): PortfolioRow[] {
  const rows = sites.map((s): PortfolioRow => {
    const runs = [...(s.audit_runs ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at));
    const done = runs.filter((r) => r.status === "done");
    const last = runs[0] ?? null;
    const score = done[0] ? runScore(done[0]) : null;
    const prev = done[1] ? runScore(done[1]) : null;
    const critical = done[0] ? criticalByRun[done[0].id] ?? 0 : 0;
    const running = !!last && !["done", "failed"].includes(last.status);
    const attention: Attention =
      last?.status === "failed" ? "failed"
      : critical > 0 ? "critical"
      : score !== null && score < 50 ? "weak"
      : !last ? "never"
      : null;
    return {
      id: s.id, label: s.label, url: s.url, score,
      change: score !== null && prev !== null ? score - prev : null,
      lastRun: last ? { id: last.id, status: last.status, created_at: last.created_at } : null,
      lastDoneRunId: done[0]?.id ?? null,
      critical, running,
      schedule: s.schedule?.enabled ? (s.schedule.cadence === "weekly" ? "Weekly" : "Monthly") : null,
      attention,
    };
  });
  // Sites that need attention first, then lowest score, then name.
  return rows.sort((a, b) =>
    ATTENTION_ORDER.indexOf(a.attention) - ATTENTION_ORDER.indexOf(b.attention)
    || (a.score ?? 101) - (b.score ?? 101)
    || a.label.localeCompare(b.label));
}

export const ATTENTION_TEXT: Record<Exclude<Attention, null>, string> = {
  failed: "Last audit didn't finish",
  critical: "Critical issues open",
  weak: "Score below 50",
  never: "Not audited yet",
};

/** Case-insensitive match on label or address, for the search box. */
export function filterRows(rows: PortfolioRow[], q: string): PortfolioRow[] {
  const t = q.trim().toLowerCase();
  return t ? rows.filter((r) => r.label.toLowerCase().includes(t) || r.url.toLowerCase().includes(t)) : rows;
}
