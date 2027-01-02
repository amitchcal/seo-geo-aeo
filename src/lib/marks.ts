import type { Finding, FindingMark, Report, Severity } from "@/lib/results";

// Issues the owner has decided to live with, or that the audit got wrong. A mark hides the issue
// from the to-do lists and fix plans of this and later audits. It never changes a score.

export type MarkKind = FindingMark["kind"];
export interface StoredMark extends FindingMark { check_id: string; severity: Severity; affected_count: number }

export const MARK_LABEL: Record<MarkKind, string> = { accepted: "Accepted", false_alarm: "False alarm" };
export const MARK_COLUMNS = "check_id, kind, note, severity, affected_count, marked_at";

const RANK: Severity[] = ["none", "info", "low", "medium", "high", "critical"];

/** More serious, or on more pages, than when it was marked: the earlier decision no longer covers it. */
export const outgrown = (m: StoredMark, f: Finding): boolean =>
  RANK.indexOf(f.severity) > RANK.indexOf(m.severity) || f.affected_count > m.affected_count;

export function applyMarks(reports: Report[], marks: StoredMark[]): Report[] {
  const by = new Map(marks.map((m) => [m.check_id, m]));
  return reports.map((r) => ({
    ...r,
    findings: r.findings.map((f) => {
      const m = by.get(f.id);
      if (!m || (f.status !== "fail" && f.status !== "warn")) return f;
      return outgrown(m, f) ? { ...f, markOutgrown: m.kind } : { ...f, mark: { kind: m.kind, note: m.note, marked_at: m.marked_at } };
    }),
  }));
}
