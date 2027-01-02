import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateReport } from "@/lib/report-schema";
import { mentionsBrand } from "@/lib/research";
import { addUsage, costFor, emptyUsage, type TokenUsage } from "./pricing";
import { applyEdits, assignTaskIds, draftLeftovers, ReviewError, type QuestionPassages, type Reviewer, type ReviewItem } from "./reviewer";

// Runs one audit with the skills' own Python pipeline:
//   run_audit.py (crawl + signals) -> draft_result.py (fixed rules) -> model review -> finalize.py (scores, comparison, validation)
// All script traffic goes through the egress proxy (HTTP_PROXY/HTTPS_PROXY), which applies
// the private-address rules. The scripts never see the app's secrets: their env is built from scratch.

export type SkillKey = "seo" | "aeo" | "geo" | "quality";
export const SKILL_KEY: Record<string, SkillKey> = { "seo-audit": "seo", "aeo-audit": "aeo", "geo-audit": "geo", "quality-audit": "quality" };

export type Stage = "crawling" | "analyzing" | "scoring" | "saving";

export interface PipelineInput {
  url: string;
  skills: SkillKey[];
  runLabel: string; // run-NNN
  maxPages: number;
  /** Previous result.json per skill, for the fixed / still open / new comparison. */
  previous?: Partial<Record<SkillKey, unknown>>;
  delaySeconds?: number;
  skipNetworkExtras?: boolean;
}

export interface PipelineDeps {
  reviewer: Reviewer;
  proxyUrl: string;
  skillsDir?: string;
  python?: string;
  onStage?: (stage: Stage, message: string, pct: number) => Promise<void> | void;
  /** Extra env for the scripts, e.g. PSI_API_KEY. Never pass app secrets here. */
  scriptEnv?: Record<string, string>;
  signal?: AbortSignal;
  keepWorkDir?: boolean;
}

export interface PipelineResult {
  reports: Record<string, unknown>[];
  pagesCrawled: number;
  crawlMs: number;
  usage: TokenUsage & { usd_cost: number; model: string | null };
  helpersFailed: Record<string, string>;
}

export class PipelineError extends Error {
  constructor(public code: "site_unreachable" | "crawl_failed" | "draft_failed" | "review_failed" | "invalid_result" | "cancelled", message: string, public retryable = false) {
    super(message);
  }
}

const SKILL_DIR: Record<SkillKey, string> = { seo: "seo-audit", aeo: "aeo-audit", geo: "geo-audit", quality: "quality-audit" };
const SIGNALS: Record<SkillKey, string[]> = {
  seo: ["seo_signals.json", "integrity.json", "schema.json", "robots.json", "cwv.json", "render.json"],
  aeo: ["question_coverage.json", "integrity.json", "aeo_signals.json", "schema.json"],
  geo: ["geo_signals.json", "integrity.json", "schema.json", "robots.json", "llms.json", "ua_access.json", "render.json"],
  quality: ["quality_signals.json", "cwv.json"],
};
const SIGNAL_CAP = 30_000; // characters per signals file sent to the reviewer
const CONTEXT_CAP = 120_000;

interface Proc { code: number | null; stdout: string; stderr: string }

export function runPython(python: string, script: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal): Promise<Proc> {
  return new Promise((resolve, reject) => {
    // -E -s: ignore PYTHON* variables and user site-packages.
    const child = spawn(python, ["-E", "-s", script, ...args], { env, signal, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { if (stdout.length < 4_000_000) stdout += d; });
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-8000); });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

/** Environment for the Python scripts, built from scratch so they never see the app's secrets. */
export function scriptEnvironment(proxyUrl: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: tmpdir(),
    LANG: "C.UTF-8",
    PYTHONIOENCODING: "utf-8",
    HTTP_PROXY: proxyUrl, http_proxy: proxyUrl,
    HTTPS_PROXY: proxyUrl, https_proxy: proxyUrl,
    NO_PROXY: "", no_proxy: "",
    ...extra,
  } as unknown as NodeJS.ProcessEnv;
}

export async function readJson<T = unknown>(p: string): Promise<T | null> {
  try { return JSON.parse(await readFile(p, "utf8")) as T; } catch { return null; }
}

async function okPages(runDir: string): Promise<number> {
  try {
    const lines = (await readFile(path.join(runDir, "crawl", "pages.jsonl"), "utf8")).split("\n").filter((l) => l.trim());
    return lines.filter((l) => { try { const p = JSON.parse(l); return p.status >= 200 && p.status < 300; } catch { return false; } }).length;
  } catch {
    return 0;
  }
}

/** Run facts and trimmed signals for the reviewer: what the evidence in the findings came from. */
async function buildContext(runDir: string, skill: SkillKey): Promise<string> {
  const run = (await readJson<Record<string, unknown>>(path.join(runDir, "run.json"))) ?? {};
  const meta = (await readJson<Record<string, unknown>>(path.join(runDir, "crawl", "meta.json"))) ?? {};
  const facts = {
    url: run.url, domain: run.domain, keywords: run.keywords,
    helpers_failed: Object.fromEntries(Object.entries((run.helpers as Record<string, { ok?: boolean; error?: string }>) ?? {})
      .filter(([, v]) => !v.ok).map(([k, v]) => [k, v.error ?? "failed"])),
    crawl: { pages_fetched: meta.pages_fetched, max_pages: meta.max_pages, stopped_reason: meta.stopped_reason,
             walls: Array.isArray(meta.walls) ? meta.walls.length : 0, blocked_by_robots: Array.isArray(meta.blocked_by_robots) ? meta.blocked_by_robots.length : 0 },
    sample_urls: run.sample_urls,
  };
  const parts = [`run: ${JSON.stringify(facts)}`];
  const repo = await readJson<Record<string, unknown>>(path.join(runDir, "signals", "repo.json"));
  if (repo) parts.push(`repo: ${JSON.stringify({ platform: repo.platform, files_by_concern: repo.files_by_concern }).slice(0, SIGNAL_CAP)}`);
  for (const f of SIGNALS[skill]) {
    const p = path.join(runDir, "signals", f);
    if (!existsSync(p)) continue;
    const txt = (await readFile(p, "utf8")).trim();
    if (txt) parts.push(`${f}${txt.length > SIGNAL_CAP ? " (trimmed)" : ""}: ${txt.slice(0, SIGNAL_CAP)}`);
  }
  return parts.join("\n\n").slice(0, CONTEXT_CAP);
}

const BUYER_QUESTIONS = 10;

/** Last run's questions, or newly written ones. Without any, the audit still finishes and is marked partial. */
async function buyerQuestions(runDir: string, previous: unknown, reviewer: Reviewer): Promise<{ questions: string[]; usage?: TokenUsage; model?: string }> {
  const before = (previous as { audit?: { target?: { questions?: string[] } } } | undefined)?.audit?.target?.questions;
  if (before?.length) return { questions: before };
  if (!reviewer.writeQuestions) return { questions: [] };
  const run = await readJson<{ domain: string }>(path.join(runDir, "run.json"));
  const signals = await readJson<{ pages: { url: string; title: string | null; intro_first_60_words: string }[] }>(path.join(runDir, "signals", "aeo_signals.json"));
  if (!run || !signals?.pages.length) return { questions: [] };
  try {
    const out = await reviewer.writeQuestions({
      domain: run.domain, count: BUYER_QUESTIONS,
      pages: signals.pages.slice(0, 40).map((p) => ({ url: p.url, title: p.title ?? "", intro: p.intro_first_60_words })),
    });
    const questions = [...new Set(out.questions.map((q) => q.replace(/\s+/g, " ").trim().replace(/^-+/, "")))]
      .filter((q) => q && !mentionsBrand(q, run.domain.split(".")[0], run.domain)).slice(0, BUYER_QUESTIONS);
    return { questions, usage: out.usage, model: out.model };
  } catch {
    return { questions: [] };
  }
}

interface QuestionCoverage { judged: boolean; summary: Record<string, number>; questions: (QuestionPassages & { status: string })[] }

/** Shared words are not an answer, so the reviewer reads the passages. If it can't, the finding says "matched by wording only". */
async function judgeCoverage(coverage: QuestionCoverage, reviewer: Reviewer): Promise<{ coverage: QuestionCoverage; usage?: TokenUsage; model?: string }> {
  if (!reviewer.judgeAnswers) return { coverage };
  try {
    const { statuses, usage, model } = await reviewer.judgeAnswers(coverage.questions.map(({ question, passages }) => ({ question, passages })));
    const questions = coverage.questions.map((q, i) => ({ ...q, status: q.passages.length ? statuses[i] : "missing" }));
    const count = (s: string) => questions.filter((q) => q.status === s).length;
    return { usage, model, coverage: { judged: true, summary: { questions: questions.length, answered: count("answered"), partly: count("partly"), missing: count("missing") }, questions } };
  } catch {
    return { coverage };
  }
}

export async function runPipeline(input: PipelineInput, deps: PipelineDeps): Promise<PipelineResult> {
  const skillsDir = deps.skillsDir ?? process.env.SKILLS_DIR ?? path.resolve(process.cwd(), "skills");
  const scripts = path.join(skillsDir, "shared", "scripts");
  const python = deps.python ?? process.env.AUDIT_PYTHON ?? "python3";
  const stage = async (s: Stage, m: string, pct: number) => { await deps.onStage?.(s, m, pct); };
  const env = scriptEnvironment(deps.proxyUrl, deps.scriptEnv);

  const work = await mkdtemp(path.join(tmpdir(), "audit-"));
  const outRoot = path.join(work, "out");
  let usage = emptyUsage();
  let model: string | null = null;
  try {
    // 1. Crawl and collect evidence.
    await stage("crawling", "Reading your site", 10);
    const t0 = Date.now();
    const args = ["--url", input.url, "--skills", ...input.skills, "--max-pages", String(input.maxPages),
      "--delay", String(input.delaySeconds ?? 1), "--out-root", outRoot, "--run-id", input.runLabel];
    if (input.skipNetworkExtras) args.push("--skip-network-extras");
    const crawl = await runPython(python, path.join(scripts, "run_audit.py"), args, env, 60 * 60_000, deps.signal);
    const crawlMs = Date.now() - t0;
    if (deps.signal?.aborted) throw new PipelineError("cancelled", "cancelled");
    let info: { run_dir: string; helpers_failed?: Record<string, string>; fatal?: string } | null = null;
    try { info = JSON.parse(crawl.stdout); } catch { /* handled below */ }
    if (crawl.code !== 0 || !info?.run_dir) {
      throw new PipelineError(info?.fatal ? "site_unreachable" : "crawl_failed", info?.fatal ?? crawl.stderr.slice(-500), !info?.fatal);
    }
    const runDir = info.run_dir;
    const meta = (await readJson<{ pages_fetched?: number }>(path.join(runDir, "crawl", "meta.json"))) ?? {};
    const pages = meta.pages_fetched ?? 0;
    // Refusals by the egress proxy (private address) and error pages are recorded as
    // fetched by the crawler; an audit needs at least one real page from the site.
    if ((await okPages(runDir)) === 0) throw new PipelineError("site_unreachable", "no page returned a successful response");

    // Buyer questions: the same ones as last time, so a repeat audit compares like with like.
    if (input.skills.includes("aeo")) {
      await stage("analyzing", "Checking your site against buyers' questions", 28);
      const asked = await buyerQuestions(runDir, input.previous?.aeo, deps.reviewer);
      if (asked.usage) { usage = addUsage(usage, asked.usage); model = asked.model ?? model; }
      if (asked.questions.length) {
        const cov = await runPython(python, path.join(scripts, "question_coverage.py"), ["--crawl", path.join(runDir, "crawl"), "--questions", ...asked.questions], env, 5 * 60_000, deps.signal);
        if (cov.code === 0) {
          const judged = await judgeCoverage(JSON.parse(cov.stdout), deps.reviewer);
          if (judged.usage) { usage = addUsage(usage, judged.usage); model = judged.model ?? model; }
          await writeFile(path.join(runDir, "signals", "question_coverage.json"), JSON.stringify(judged.coverage));
        }
        const runPath = path.join(runDir, "run.json");
        await writeFile(runPath, JSON.stringify({ ...(await readJson<object>(runPath)), questions: asked.questions }, null, 2));
      }
    }

    // Previous results for the comparison block.
    const prevDir = path.join(work, "previous");
    await mkdir(prevDir, { recursive: true });

    const reports: Record<string, unknown>[] = [];
    for (const [i, skill] of input.skills.entries()) {
      const pct = 30 + Math.round((i / input.skills.length) * 55);
      // 2. Fixed-rule draft.
      await stage("analyzing", `Checking ${skill.toUpperCase()} signals`, pct);
      const draft = await runPython(python, path.join(scripts, "draft_result.py"), ["--run-dir", runDir, "--skill", skill], env, 5 * 60_000, deps.signal);
      if (draft.code !== 0) throw new PipelineError("draft_failed", draft.stderr.slice(-500));
      const resultPath = path.join(runDir, skill, "result.json");
      const result = (await readJson<Record<string, unknown> & { findings: never[]; summary: { headline: string } }>(resultPath))!;
      const review = (await readJson<{ must_review: ReviewItem[] }>(path.join(runDir, skill, "review.json"))) ?? { must_review: [] };

      // 3. Model review of the judgment checks only.
      const instructions = [
        await readFile(path.join(skillsDir, SKILL_DIR[skill], "SKILL.md"), "utf8"),
        await readFile(path.join(skillsDir, "shared", "scoring.md"), "utf8"),
      ].join("\n\n---\n\n");
      const context = await buildContext(runDir, skill);
      const ids = new Set(review.must_review.map((m) => m.id));
      let errors: string[] | undefined;
      let finalOut: { errors: string[] } | null = null;

      for (let attempt = 0; attempt < 2; attempt++) {
        if (review.must_review.length) {
          try {
            const r = await deps.reviewer.review({
              skill, instructions, mustReview: review.must_review, context, errors,
              findings: (result.findings as { id: string }[]).filter((f) => ids.has(f.id)),
            });
            usage = addUsage(usage, r.usage);
            model = r.model;
            applyEdits(result, review.must_review, r.output);
          } catch (e) {
            if (e instanceof ReviewError) {
              const u = (e as unknown as { usage?: TokenUsage }).usage;
              if (u) usage = addUsage(usage, u);
              if (attempt === 0 && e.code === "invalid_output") { errors = [e.message]; continue; }
              throw new PipelineError("review_failed", e.message, e.retryable);
            }
            throw e;
          }
        }
        assignTaskIds(result.findings);
        const left = draftLeftovers(result);
        if (left.length && attempt === 0) { errors = left.map((l) => `${l} still contains a DRAFT text`); continue; }

        // 4. Scores, comparison and schema validation by finalize.py.
        await stage("scoring", `Scoring ${skill.toUpperCase()}`, pct + 10);
        await writeFile(resultPath, JSON.stringify(result, null, 2));
        const fargs = ["--result", resultPath, "--write"];
        if (input.previous?.[skill]) {
          const prevPath = path.join(prevDir, `${skill}.json`);
          await writeFile(prevPath, JSON.stringify(input.previous[skill]));
          fargs.push("--previous", prevPath);
        }
        const fin = await runPython(python, path.join(scripts, "finalize.py"), fargs, env, 2 * 60_000, deps.signal);
        try { finalOut = JSON.parse(fin.stdout); } catch { finalOut = { errors: [fin.stderr.slice(-300) || "finalize failed"] }; }
        if (fin.code === 0 && finalOut && !finalOut.errors?.length) break;
        errors = (finalOut?.errors ?? []).slice(0, 30);
        Object.assign(result, (await readJson(resultPath)) ?? {});
        finalOut = null;
      }
      if (!finalOut) throw new PipelineError("invalid_result", `result for ${skill} failed validation: ${(errors ?? []).join("; ").slice(0, 400)}`);
      const report = (await readJson<Record<string, unknown>>(resultPath))!;
      const problems = validateReport(report, skillsDir);
      if (problems.length) throw new PipelineError("invalid_result", `result for ${skill} does not match the report schema: ${problems.join("; ").slice(0, 400)}`);
      reports.push(report);
    }

    return {
      reports,
      pagesCrawled: pages,
      crawlMs,
      usage: { ...usage, usd_cost: model ? costFor(model, usage) : 0, model },
      helpersFailed: info.helpers_failed ?? {},
    };
  } finally {
    if (!deps.keepWorkDir) await rm(work, { recursive: true, force: true });
  }
}
