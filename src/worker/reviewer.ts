import { z } from "zod";
import type { TokenUsage } from "./pricing";

// The model's part of an audit: judge the checks draft_result.py could not decide
// and write the plain-language texts. Everything else (crawl, mechanical checks,
// scores, comparison) is fixed code, so re-audits stay comparable.

export const FindingEdit = z.object({
  id: z.string(),
  status: z.enum(["fail", "warn", "pass", "not_assessed"]),
  severity: z.enum(["critical", "high", "medium", "low", "info", "none"]),
  confidence: z.enum(["high", "medium", "low"]),
  impact: z.string().nullable(),
  recommendation: z.string().nullable(),
  fix: z
    .object({
      files: z.array(z.string()),
      effort: z.enum(["S", "M", "L"]),
      risky: z.boolean(),
      needs_human_decision: z.boolean(),
    })
    .nullable(),
});
export type FindingEdit = z.infer<typeof FindingEdit>;

export const ReviewOutput = z.object({
  headline: z.string(),
  edits: z.array(FindingEdit),
});
export type ReviewOutput = z.infer<typeof ReviewOutput>;

export interface ReviewItem { id: string; why: string }

export interface ReviewRequest {
  skill: "seo" | "aeo" | "geo" | "quality";
  /** SKILL.md plus scoring.md: the same instructions the skill follows in Claude Code. */
  instructions: string;
  /** Draft findings that need judgment, with their evidence. */
  findings: unknown[];
  mustReview: ReviewItem[];
  /** Run facts and trimmed signals the evidence came from. */
  context: string;
  /** Set on a repair attempt: what finalize.py rejected last time. */
  errors?: string[];
}

export interface ReviewResponse {
  output: ReviewOutput;
  usage: TokenUsage;
  model: string;
}

export const BuyerQuestions = z.object({ questions: z.array(z.string()) });
export const AnswerStatus = z.enum(["answered", "partly", "missing"]);
export const AnswerJudgements = z.object({ judgements: z.array(z.object({ number: z.number(), status: AnswerStatus })) });
export interface QuestionPassages { question: string; passages: { url: string; heading: string; text: string }[] }

export interface Reviewer {
  /** Questions buyers would ask before choosing a business like this one, for the answer-coverage check. */
  writeQuestions?(o: { domain: string; pages: { url: string; title: string; intro: string }[]; count: number }): Promise<{ questions: string[]; usage: TokenUsage; model: string }>;
  /** Reads the closest passages for each question and says whether they answer it. One status per question, in order. */
  judgeAnswers?(questions: QuestionPassages[]): Promise<{ statuses: z.infer<typeof AnswerStatus>[]; usage: TokenUsage; model: string }>;
  review(req: ReviewRequest): Promise<ReviewResponse>;
}

export class ReviewError extends Error {
  constructor(public code: "refused" | "invalid_output" | "api_error", message: string, public retryable = false) {
    super(message);
  }
}

type Finding = Record<string, unknown> & { id: string; status: string; severity: string };

/**
 * Applies the model's edits to result.json, with guards the model cannot talk its way past:
 * only ids listed in review.json change, not_assessed never becomes pass (or any other
 * status: no new evidence exists), and fail/warn keeps a real severity.
 */
export function applyEdits(result: { findings: Finding[]; summary: { headline: string } }, mustReview: ReviewItem[], out: ReviewOutput) {
  const allowed = new Set(mustReview.map((m) => m.id));
  const ignored: string[] = [];
  for (const e of out.edits) {
    const f = result.findings.find((x) => x.id === e.id);
    if (!f || !allowed.has(e.id)) { ignored.push(e.id); continue; }

    const wasNotAssessed = f.status === "not_assessed";
    const status = wasNotAssessed ? "not_assessed" : e.status === "not_assessed" ? f.status : e.status;
    f.status = status;
    f.confidence = e.confidence;

    if (status === "pass" || status === "not_assessed") {
      f.severity = "none";
      delete f.impact;
      delete f.recommendation;
      delete f.fix;
      continue;
    }
    f.severity = e.severity === "none" ? (f.severity === "none" ? "low" : f.severity) : e.severity;
    if (e.impact) f.impact = e.impact.trim();
    if (e.recommendation) f.recommendation = e.recommendation.trim();
    if (e.fix) f.fix = { ...e.fix };
  }
  if (out.headline.trim()) result.summary.headline = out.headline.trim();
  return { ignored };
}

/** Gives each open finding a fix task id (T001...), most severe first; findings touching the same files share a task. */
export function assignTaskIds(findings: Finding[]) {
  const order = ["critical", "high", "medium", "low", "info"];
  const open = findings
    .filter((f) => f.status === "fail" || f.status === "warn")
    .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  const byFiles = new Map<string, string>();
  let n = 0;
  for (const f of open) {
    const fix = (f.fix as Record<string, unknown> | undefined) ?? {};
    const files = Array.isArray(fix.files) ? [...(fix.files as string[])].sort() : [];
    const key = files.length ? files.join("|") : `solo:${f.id}`;
    let task = byFiles.get(key);
    if (!task) { task = `T${String(++n).padStart(3, "0")}`; byFiles.set(key, task); }
    f.fix = { ...fix, task_id: task };
  }
}

/** Lists texts still starting with the DRAFT marker, so a repair round can name them. */
export function draftLeftovers(result: { findings: Finding[]; summary: { headline: string } }): string[] {
  const left: string[] = [];
  if (/^DRAFT/i.test(result.summary.headline)) left.push("summary.headline");
  for (const f of result.findings) {
    for (const k of ["impact", "recommendation"] as const) {
      if (typeof f[k] === "string" && /^DRAFT/i.test(f[k] as string)) left.push(`${f.id}.${k}`);
    }
  }
  return left;
}
