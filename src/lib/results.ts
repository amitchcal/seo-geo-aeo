// Turns stored result.json reports into what the results screens show.
// Pure functions: no database, no React, so they are easy to test.

export type SkillName = "seo-audit" | "aeo-audit" | "geo-audit" | "quality-audit";
export type Severity = "critical" | "high" | "medium" | "low" | "info" | "none";
export type Status = "fail" | "warn" | "pass" | "not_assessed";

export interface FindingMark { kind: "accepted" | "false_alarm"; note: string | null; marked_at: string }

export interface Finding {
  id: string;
  category: string;
  title: string;
  status: Status;
  severity: Severity;
  confidence: "high" | "medium" | "low";
  affected_urls: string[];
  affected_count: number;
  impact?: string;
  recommendation?: string;
  not_assessed_reason?: { code: string; detail: string };
  fix?: { task_id?: string; files?: string[]; effort?: "S" | "M" | "L"; risky?: boolean };
  /** Set by applyMarks (marks.ts), never stored in the report. */
  mark?: FindingMark;
  /** Was marked, but has become worse since, so it counts as open again. */
  markOutgrown?: FindingMark["kind"];
}

/** Needs attention: found by the audit, and not accepted or marked as a false alarm. */
export const isOpen = (f: Finding): boolean => (f.status === "fail" || f.status === "warn") && !f.mark;

/** How much of an audit ran, as finalize.py wrote it (scoring.md v1.1). */
export interface Coverage { checks_run: number; checks_applicable: number; partial: boolean; missing_required: string[]; not_run: string[] }

export interface Report {
  audit: { skill: SkillName; run_id: string; crawl: { pages_fetched: number } };
  score: { overall: number | null; method?: string; categories: { category: string; score: number | null }[]; coverage?: Coverage };
  summary: { headline: string; counts: Record<"critical" | "high" | "medium" | "low" | "info" | "pass" | "not_assessed", number> };
  findings: Finding[];
  comparison: null | {
    previous_run_id?: string; previous_score?: number | null; score_change?: number | null;
    fixed?: string[]; still_open?: string[]; regressed?: string[]; new?: string[]; not_comparable?: { finding_id: string }[];
  };
}

export const SKILL_ORDER: SkillName[] = ["seo-audit", "aeo-audit", "geo-audit", "quality-audit"];
const SEVERITY_RANK: Severity[] = ["critical", "high", "medium", "low", "info", "none"];

// Same weights as scoring.md section 3, so the priority order matches what lowers the score most.
const BASE: Record<Severity, number> = { critical: 60, high: 30, medium: 15, low: 6, info: 0, none: 0 };
const CONF = { high: 1, medium: 0.75, low: 0.5 } as const;

export function deduction(f: Finding, pagesFetched: number): number {
  if (f.status !== "fail" && f.status !== "warn") return 0;
  const share = pagesFetched > 0 ? f.affected_count / pagesFetched : 1;
  const scope = f.affected_count === 0 || share >= 0.25 ? 1 : share >= 0.05 ? 0.7 : 0.4;
  return BASE[f.severity] * scope * (CONF[f.confidence] ?? 1) * (f.status === "fail" ? 1 : 0.6);
}

/** A plain word for a score, for people who don't read numbers closely. */
export function scoreBand(score: number | null): { label: string; tone: "good" | "fair" | "poor" | "none" } {
  if (score === null || Number.isNaN(score)) return { label: "Not enough data", tone: "none" };
  if (score >= 80) return { label: "Strong", tone: "good" };
  if (score >= 50) return { label: "Needs work", tone: "fair" };
  return { label: "Weak", tone: "poor" };
}

// Same list as required_checks in finding-ids.json, for reports saved before v1.1.
const REQUIRED: Partial<Record<SkillName, string[]>> = { "aeo-audit": ["AEO-ANSWER-COVERAGE"] };

/** How much of an audit ran. Older reports are worked out from their findings by the same rule. */
export function coverageOf(r: Report): Coverage {
  if (r.score.coverage) return r.score.coverage;
  const skipped = r.findings.filter((f) => f.status === "not_assessed");
  const not_run = skipped.filter((f) => f.not_assessed_reason?.code !== "not_applicable").map((f) => f.id);
  const checks_run = r.findings.length - skipped.length;
  const checks_applicable = checks_run + not_run.length;
  const missing_required = (REQUIRED[r.audit.skill] ?? []).filter((id) => not_run.includes(id));
  return { checks_run, checks_applicable, missing_required, not_run, partial: missing_required.length > 0 || checks_run < 0.6 * checks_applicable };
}

/** True when any audit behind an overall score is partial, so the score must say so. */
export const isPartial = (reports: Report[]): boolean => reports.some((r) => coverageOf(r).partial);

/** "Partial: 3 of 14 checks did not run", or null when every applicable check ran. */
export function coverageNote(r: Report): string | null {
  const c = coverageOf(r);
  if (!c.not_run.length) return null;
  const n = `${c.not_run.length} of ${c.checks_applicable} checks did not run`;
  if (!c.partial) return n;
  return `Partial: ${n}${c.missing_required.includes("AEO-ANSWER-COVERAGE") ? ", including whether your site answers buyers' questions" : ""}`;
}

/** Overall = plain average of the audits that produced a score. */
export function overallScore(reports: Report[]): number | null {
  const scores = reports.map((r) => r.score.overall).filter((s): s is number => typeof s === "number");
  if (!scores.length) return null;
  return Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10;
}

export interface Priority extends Finding { skill: SkillName; weight: number }

/** The few fixes that matter most across all audits: highest score impact first, then severity, then reach. */
export function topPriorities(reports: Report[], n = 5): Priority[] {
  const all: Priority[] = [];
  for (const r of reports) {
    for (const f of r.findings) {
      const w = deduction(f, r.audit.crawl.pages_fetched);
      if (isOpen(f)) all.push({ ...f, skill: r.audit.skill, weight: w });
    }
  }
  all.sort((a, b) =>
    b.weight - a.weight ||
    SEVERITY_RANK.indexOf(a.severity) - SEVERITY_RANK.indexOf(b.severity) ||
    b.affected_count - a.affected_count ||
    a.id.localeCompare(b.id));
  return all.slice(0, n);
}

export interface FindingGroup { category: string; open: Finding[]; marked: Finding[]; passed: Finding[]; notAssessed: Finding[] }

/** Findings of one audit grouped by category; open issues first, most severe first. */
export function groupFindings(report: Report): FindingGroup[] {
  const groups = new Map<string, FindingGroup>();
  for (const f of report.findings) {
    const g = groups.get(f.category) ?? { category: f.category, open: [], marked: [], passed: [], notAssessed: [] };
    if (isOpen(f)) g.open.push(f);
    else if (f.mark) g.marked.push(f);
    else if (f.status === "pass") g.passed.push(f);
    else g.notAssessed.push(f);
    groups.set(f.category, g);
  }
  const bySeverity = (a: Finding, b: Finding) => SEVERITY_RANK.indexOf(a.severity) - SEVERITY_RANK.indexOf(b.severity);
  const list = [...groups.values()];
  for (const g of list) g.open.sort(bySeverity);
  return list.sort((a, b) => b.open.length - a.open.length || a.category.localeCompare(b.category));
}

const CATEGORY_LABELS: Record<string, string> = {
  crawl: "Crawling and indexing", onpage: "Page titles and tags", technical: "Technical health",
  structured: "Structured data", content: "Content quality",
  buyer_questions: "Buyers' questions answered", answers: "Direct answers", answer_schema: "Answer markup", format: "Answer formatting",
  entity: "Business identity", voice_local: "Voice and local search",
  access: "AI assistant access", citability: "Easy to quote", freshness: "Freshness", html: "Readable without scripts",
  accessibility: "Accessibility", security: "Security basics", usability: "Ease of use", privacy: "Privacy", polish: "Finishing touches",
};

/** Plain name for a category key from finding-ids.json. */
export function categoryLabel(key: string): string {
  if (CATEGORY_LABELS[key]) return CATEGORY_LABELS[key];
  const s = key.replace(/[_-]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function openCount(r: Report): number {
  return r.findings.filter(isOpen).length;
}

/** Re-audit counts for a skill card. */
export function changeSummary(r: Report): { fixed: number; open: number; added: number; scoreChange: number | null } | null {
  const c = r.comparison;
  if (!c) return null;
  const marked = new Set(r.findings.filter((f) => f.mark).map((f) => f.id));
  const n = (ids?: string[]) => (ids ?? []).filter((id) => !marked.has(id)).length;
  return {
    fixed: c.fixed?.length ?? 0,
    open: n(c.still_open),
    added: n(c.new) + n(c.regressed),
    scoreChange: typeof c.score_change === "number" ? c.score_change : null,
  };
}

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical", high: "High", medium: "Medium", low: "Low", info: "For your information", none: "",
};

export const NOT_ASSESSED_LABEL: Record<string, string> = {
  blocked_by_robots: "Your robots.txt asked us not to read these pages.",
  login_wall: "These pages need a login.",
  bot_challenge: "A bot check blocked our reader.",
  rate_limited: "Your server asked us to slow down.",
  http_error: "Your server returned an error.",
  no_repo_access: "Needs access to your code repository.",
  tool_unavailable: "A measuring tool was unavailable during this run.",
  api_quota: "An external measuring service was over its limit.",
  input_missing: "Needs information you haven't given yet (for example, questions your buyers ask).",
  not_applicable: "Doesn't apply to this site.",
  page_cap_reached: "Beyond the number of pages your plan reads.",
};

// ---------------------------------------------------------------------------
// Live progress
// ---------------------------------------------------------------------------

export const PROGRESS_STEPS = [
  { status: "queued", label: "Waiting to start" },
  { status: "crawling", label: "Reading your site" },
  { status: "analyzing", label: "Checking each page" },
  { status: "scoring", label: "Scoring" },
  { status: "saving", label: "Saving your results" },
] as const;

export function progressState(status: string): { step: number; finished: boolean; failed: boolean } {
  if (status === "done") return { step: PROGRESS_STEPS.length, finished: true, failed: false };
  if (status === "failed") return { step: -1, finished: true, failed: true };
  const i = PROGRESS_STEPS.findIndex((s) => s.status === status);
  return { step: Math.max(0, i), finished: false, failed: false };
}

// ---------------------------------------------------------------------------
// Re-audit comparison (uses the comparison block finalize.py wrote)
// ---------------------------------------------------------------------------

export interface ChangeItem { id: string; title: string; severity: Severity; before?: number; after?: number; regressed?: boolean }
export interface ComparisonDetail {
  skill: SkillName;
  previousRun: string | null;
  previousScore: number | null;
  score: number | null;
  scoreChange: number | null;
  fixed: ChangeItem[];
  stillOpen: ChangeItem[];
  added: ChangeItem[];
  notComparable: number;
}

/** Names every id in the comparison block, using this run's findings (every check is reported every run). */
export function comparisonDetail(current: Report, previous?: Report): ComparisonDetail | null {
  const c = current.comparison;
  if (!c) return null;
  const now = new Map(current.findings.map((f) => [f.id, f]));
  const then = new Map((previous?.findings ?? []).map((f) => [f.id, f]));
  const item = (id: string, extra: Partial<ChangeItem> = {}): ChangeItem => {
    const f = now.get(id) ?? then.get(id);
    return { id, title: f?.title ?? id, severity: (now.get(id)?.severity ?? then.get(id)?.severity ?? "none") as Severity, ...extra };
  };
  const unmarked = (id: string) => !now.get(id)?.mark;
  const bySev = (a: ChangeItem, b: ChangeItem) => SEVERITY_RANK.indexOf(a.severity) - SEVERITY_RANK.indexOf(b.severity);
  return {
    skill: current.audit.skill,
    previousRun: c.previous_run_id ?? null,
    previousScore: typeof c.previous_score === "number" ? c.previous_score : null,
    score: current.score.overall,
    scoreChange: typeof c.score_change === "number" ? c.score_change : null,
    fixed: (c.fixed ?? []).map((id) => ({ ...item(id), severity: then.get(id)?.severity ?? item(id).severity })).sort(bySev),
    stillOpen: (c.still_open ?? []).filter(unmarked).map((id) => item(id, { before: then.get(id)?.affected_count, after: now.get(id)?.affected_count })).sort(bySev),
    added: [...(c.regressed ?? []).filter(unmarked).map((id) => item(id, { regressed: true })), ...(c.new ?? []).filter(unmarked).map((id) => item(id))].sort(bySev),
    notComparable: c.not_comparable?.length ?? 0,
  };
}

export interface TrendPoint { runLabel: string; date: string; score: number }

/** Scores of finished runs per audit, oldest first, for the trend charts. */
export function scoreTrend(runs: { run_label: string; created_at: string; status: string; scores: Partial<Record<SkillName, number | null>> }[]): Record<SkillName, TrendPoint[]> {
  const out: Record<SkillName, TrendPoint[]> = { "seo-audit": [], "aeo-audit": [], "geo-audit": [], "quality-audit": [] };
  const done = runs.filter((r) => r.status === "done").sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const r of done) {
    for (const s of SKILL_ORDER) {
      const v = r.scores[s];
      if (typeof v === "number") out[s].push({ runLabel: r.run_label, date: r.created_at, score: v });
    }
  }
  return out;
}
