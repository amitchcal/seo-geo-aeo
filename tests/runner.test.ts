import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { days, newWorkspace, pool, rpc, setPlan } from "./helpers/db";
import { startFixtureSite } from "./helpers/fixture-site";
import { addSite } from "@/lib/sites";
import { startRun } from "@/lib/runs";
import { isBlockedAddress } from "@/lib/net/ssrf";
import { processRun } from "@/worker/process-run";
import { applyEdits, assignTaskIds, ReviewError, type ReviewOutput, type Reviewer, type ReviewRequest } from "@/worker/reviewer";

// Phase 3: the audit engine end to end, with the real Python scripts crawling a local
// sample site through the egress proxy, and a simulated reviewer in place of Claude.

let site: Awaited<ReturnType<typeof startFixtureSite>>;
beforeAll(async () => { site = await startFixtureSite(); });
afterAll(async () => { site.server.close(); await pool.end(); });

/** public.test resolves to the local sample site; everything else to a private address. */
const proxyOptions = (dns: "public" | "rebound" = "public") => ({
  resolve: async (h: string) => (h === "public.test" && dns === "public" ? ["127.0.0.1"] : ["10.0.0.8"]),
  isBlocked: (ip: string) => (ip === "127.0.0.1" ? false : isBlockedAddress(ip)),
  dialPort: () => site.port,
});

/** Simulated reviewer: keeps statuses, writes plain texts, records each request. */
function mockReviewer(tweak?: (req: ReviewRequest, out: ReviewOutput, call: number) => ReviewOutput | never): Reviewer & { calls: ReviewRequest[] } {
  const calls: ReviewRequest[] = [];
  return {
    calls,
    async review(req) {
      calls.push(req);
      const out: ReviewOutput = {
        headline: `The ${req.skill.toUpperCase()} basics are mostly in place, with a few fixes to make.`,
        edits: req.mustReview.map((m) => {
          const f = (req.findings as { id: string; status: "fail" | "warn" | "pass" | "not_assessed"; severity: "low" }[]).find((x) => x.id === m.id)!;
          const open = f.status === "fail" || f.status === "warn";
          return {
            id: m.id, status: f.status, severity: open && f.severity === ("none" as never) ? "low" : f.severity, confidence: "medium",
            impact: open ? "This weakens how clearly search and answer engines can read the page." : null,
            recommendation: open ? "Update the page template so every page carries this element." : null,
            fix: open ? { files: [], effort: "S", risky: false, needs_human_decision: false } : null,
          };
        }),
      };
      return { output: tweak ? tweak(req, out, calls.length) : out, model: "claude-opus-5-6",
               usage: { input_tokens: 2000, output_tokens: 500, cache_read_tokens: 1000, cache_write_tokens: 3000 } };
    },
  };
}

async function newRun(skills = ["seo-audit", "aeo-audit", "geo-audit"]) {
  const w = await newWorkspace();
  await setPlan(w.org, "growth", "active", days(-1), null);
  const s = await addSite(rpc, { orgId: w.org, userId: w.user, url: "http://public.test/", checkReachable: false, resolve: async () => ["93.184.216.34"] });
  if (!s.ok) throw new Error(s.message);
  const r = await startRun(rpc, { orgId: w.org, userId: w.user, siteId: s.siteId, skills });
  if (!r.ok) throw new Error(r.reason);
  return { ...w, siteId: s.siteId, runId: r.runId };
}

const opts = (reviewer: Reviewer, extra: Partial<Parameters<typeof processRun>[2]> = {}) => ({
  reviewer, finalAttempt: true, proxyOptions: proxyOptions(), delaySeconds: 0.5, skipNetworkExtras: true, ...extra,
});

const usage = async (org: string) => (await pool.query("select runs_used, runs_reserved from usage_periods where org_id = $1", [org])).rows[0];

describe("buyers' questions", () => {
  const aeo = async (reviewer: Reviewer, w = newRun(["aeo-audit"])) => {
    const run = await w;
    const res = await processRun(rpc, run.runId, opts(reviewer));
    expect(res, JSON.stringify(res)).toMatchObject({ status: "done" });
    const { rows: [r] } = await pool.query("select report from audit_results where run_id = $1", [run.runId]);
    return { ...run, report: r.report, finding: r.report.findings.find((x: { id: string }) => x.id === "AEO-ANSWER-COVERAGE") };
  };
  const usage = { input_tokens: 10, output_tokens: 10, cache_read_tokens: 0, cache_write_tokens: 0 };

  it("checks each question against the site, and asks the same ones again next time", async () => {
    let written = 0;
    const reviewer: Reviewer = { ...mockReviewer(), writeQuestions: async () => { written++; return { usage, model: "claude-opus-5-6", questions: ["What does a website audit check?", "Who repairs payroll printers in Delhi?", "Is Public good?"] }; },
      judgeAnswers: async (qs) => ({ usage, model: "claude-opus-5-6", statuses: qs.map((q) => (q.question.startsWith("What") ? "partly" as const : "answered" as const)) }) };
    const first = await aeo(reviewer);
    expect(first.report.audit.target.questions).toEqual(["What does a website audit check?", "Who repairs payroll printers in Delhi?"]); // names the site: dropped
    // The reader overrules the wording match, but cannot call a question answered when no passage was found.
    expect(first.finding).toMatchObject({ status: "fail", severity: "high" });
    expect(first.finding.evidence[0].detail).toBe("0 of 2 buyer questions are answered on the site, 1 partly, 1 not at all");
    expect(first.report.score.categories.find((c: { category: string }) => c.category === "buyer_questions")).toMatchObject({ weight: 0.4, score: 25 });
    expect(first.report.score.coverage).toMatchObject({ missing_required: [] });
    const r = await startRun(rpc, { orgId: first.org, userId: first.user, siteId: first.siteId, skills: ["aeo-audit"] });
    if (!r.ok) throw new Error(r.reason);
    const second = await aeo(reviewer, Promise.resolve({ ...first, runId: r.runId }));
    expect(second.report.audit.target.questions).toEqual(first.report.audit.target.questions);
    expect(written).toBe(1);
  }, 120_000);

  it("finishes as a partial audit when no questions could be written", async () => {
    const { report, finding } = await aeo({ ...mockReviewer(), writeQuestions: async () => { throw new Error("offline"); } });
    expect(finding.status).toBe("not_assessed");
    expect(report.score.coverage).toMatchObject({ partial: true, missing_required: ["AEO-ANSWER-COVERAGE"] });
  }, 60_000);
});

it("says so when answers were only matched by wording", async () => {
  const { runId } = await newRun(["aeo-audit"]);
  await processRun(rpc, runId, opts({ ...mockReviewer(), writeQuestions: async () => ({ usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0 }, model: "claude-opus-5-6", questions: ["What does a website audit check?"] }) }));
  const { rows: [r] } = await pool.query("select report from audit_results where run_id = $1", [runId]);
  expect(r.report.findings.find((x: { id: string }) => x.id === "AEO-ANSWER-COVERAGE").evidence[0].detail).toContain("matched by wording only");
}, 60_000);

describe("running an audit", () => {
  it("crawls, reviews, scores and saves all three audits, then uses one credit", async () => {
    const { org, runId } = await newRun();
    const reviewer = mockReviewer();
    const res = await processRun(rpc, runId, opts(reviewer));
    expect(res, JSON.stringify(res)).toMatchObject({ status: "done" });

    const { rows: [run] } = await pool.query("select * from audit_runs where id = $1", [runId]);
    expect(run.status).toBe("done");
    expect(run.pages_crawled).toBeGreaterThanOrEqual(4);
    expect(Number(run.input_tokens)).toBe(6000);            // three skills x 2000
    expect(Number(run.usd_cost)).toBeGreaterThan(0);
    expect(run.skill_versions).toMatchObject({ "seo-audit": expect.any(String) });

    const { rows: results } = await pool.query("select skill, score, report from audit_results where run_id = $1 order by skill", [runId]);
    expect(results.map((r) => r.skill)).toEqual(["aeo-audit", "geo-audit", "seo-audit"]);
    for (const r of results) {
      expect(r.report.schema_version).toBe("1.0.0");
      expect(JSON.stringify(r.report)).not.toMatch(/"DRAFT/);
      expect(r.report.summary.headline).toContain("basics");
    }
    const { rows: [f] } = await pool.query("select count(*)::int n from findings where run_id = $1", [runId]);
    expect(f.n).toBeGreaterThan(20);

    const { rows: stages } = await pool.query("select distinct stage from run_events where run_id = $1", [runId]);
    expect(stages.map((s) => s.stage).sort()).toEqual(["analyzing", "crawling", "done", "queued", "saving", "scoring"]);
    expect(await usage(org)).toEqual({ runs_used: 1, runs_reserved: 0 });
    expect(reviewer.calls[0].instructions).toContain("SEO"); // SKILL.md is the system prompt
  }, 120_000);

  it("runs the website quality audit and finds the sample site's real gaps", async () => {
    const { runId } = await newRun(["quality-audit"]);
    const res = await processRun(rpc, runId, opts(mockReviewer()));
    expect(res, JSON.stringify(res)).toMatchObject({ status: "done" });
    const { rows: [r] } = await pool.query("select skill, score, report from audit_results where run_id = $1", [runId]);
    expect(r.skill).toBe("quality-audit");
    const status = Object.fromEntries(r.report.findings.map((f: { id: string; status: string }) => [f.id, f.status]));
    expect(Object.keys(status).filter((id) => id.startsWith("QLT-"))).toHaveLength(21);
    expect(status["QLT-SEC-HEADERS"]).toBe("fail");
    expect(status["QLT-SEC-SECRETS"]).toBe("pass");
    expect(status["QLT-UX-404"]).toBe("pass");          // the sample site answers 404 correctly
    expect(status["QLT-A11Y-RENDERED"]).toBe("not_assessed"); // no speed service in tests, never guessed
    expect(status["QLT-PRIV-POLICY"]).not.toBe("pass"); // it has no privacy page
  }, 60_000);

  it("a re-audit compares against the previous run", async () => {
    const { org, user, siteId, runId } = await newRun(["seo-audit"]);
    await processRun(rpc, runId, opts(mockReviewer()));
    const again = await startRun(rpc, { orgId: org, userId: user, siteId, skills: ["seo-audit"], trigger: "reaudit" });
    if (!again.ok) throw new Error(again.reason);
    expect(await processRun(rpc, again.runId, opts(mockReviewer()))).toMatchObject({ status: "done" });
    const { rows: [r] } = await pool.query("select report from audit_results where run_id = $1", [again.runId]);
    expect(r.report.comparison).not.toBeNull();
    expect(r.report.audit.run_id).toBe("run-002");
  }, 120_000);

  it("asks the reviewer once more when it leaves a DRAFT text, then succeeds", async () => {
    const { runId } = await newRun(["seo-audit"]);
    const reviewer = mockReviewer((_req, out, call) =>
      call === 1 ? { headline: "", edits: out.edits.map((e) => ({ ...e, impact: null })) } : out);
    expect(await processRun(rpc, runId, opts(reviewer))).toMatchObject({ status: "done" });
    expect(reviewer.calls).toHaveLength(2);
    expect(reviewer.calls[1].errors?.some((e) => e.includes("DRAFT"))).toBe(true);
  }, 120_000);

  it("a reviewer that keeps failing: retried by the queue, then recorded as failed with the credit returned", async () => {
    const { org, runId } = await newRun(["aeo-audit"]);
    const broken: Reviewer = { async review() { throw new ReviewError("invalid_output", "bad output", true); } };
    expect(await processRun(rpc, runId, opts(broken, { finalAttempt: false }))).toMatchObject({ status: "retry", code: "review_failed" });
    expect((await pool.query("select status from audit_runs where id = $1", [runId])).rows[0].status).not.toBe("failed");
    expect(await processRun(rpc, runId, opts(broken))).toMatchObject({ status: "failed", code: "review_failed" });
    const { rows: [run] } = await pool.query("select status, error_code, attempts from audit_runs where id = $1", [runId]);
    expect(run).toMatchObject({ status: "failed", error_code: "review_failed", attempts: 2 });
    expect(await usage(org)).toEqual({ runs_used: 0, runs_reserved: 0 });
  }, 120_000);

  it("a site whose DNS now points to a private address is never crawled", async () => {
    const { org, runId } = await newRun(["geo-audit"]);
    const reviewer = mockReviewer();
    const res = await processRun(rpc, runId, opts(reviewer, { proxyOptions: proxyOptions("rebound") }));
    expect(res).toMatchObject({ status: "failed", code: "site_unreachable" });
    expect(reviewer.calls).toHaveLength(0);
    expect(await usage(org)).toEqual({ runs_used: 0, runs_reserved: 0 });
  }, 120_000);

  it("a finished run is not processed again", async () => {
    const { runId } = await newRun(["seo-audit"]);
    await processRun(rpc, runId, opts(mockReviewer()));
    expect(await processRun(rpc, runId, opts(mockReviewer()))).toEqual({ status: "skipped" });
  }, 120_000);

  it("only the service role can call the runner functions", async () => {
    const c = await pool.connect();
    try {
      await c.query("set role authenticated");
      await expect(c.query("select * from audit.claim_run(gen_random_uuid())")).rejects.toThrow(/permission denied/);
      await expect(c.query("select audit.save_run_results(gen_random_uuid(), '[]', 0, '{}', '{}')")).rejects.toThrow(/permission denied/);
    } finally {
      await c.query("reset role");
      c.release();
    }
  });
});

describe("reviewer guards", () => {
  const base = () => ({
    summary: { headline: "DRAFT headline: x" },
    findings: [
      { id: "SEO-A", status: "not_assessed", severity: "none" },
      { id: "SEO-B", status: "fail", severity: "medium", impact: "DRAFT: x", recommendation: "DRAFT: y" },
      { id: "SEO-C", status: "fail", severity: "high" },
    ],
  });
  const edit = (id: string, status: "fail" | "warn" | "pass" | "not_assessed", severity: "high" | "none" | "low" = "low") =>
    ({ id, status, severity, confidence: "high" as const, impact: "Real impact.", recommendation: "Real fix.", fix: null });

  it("never upgrades not_assessed and ignores ids that were not up for review", () => {
    const r = base();
    const { ignored } = applyEdits(r as never, [{ id: "SEO-A", why: "" }, { id: "SEO-B", why: "" }],
      { headline: "Plain headline.", edits: [edit("SEO-A", "pass"), edit("SEO-B", "warn"), edit("SEO-C", "pass")] });
    expect(r.findings[0]).toMatchObject({ status: "not_assessed", severity: "none" });
    expect(r.findings[1]).toMatchObject({ status: "warn", severity: "low", impact: "Real impact." });
    expect(r.findings[2]).toMatchObject({ status: "fail", severity: "high" }); // unchanged
    expect(ignored).toEqual(["SEO-C"]);
    expect(r.summary.headline).toBe("Plain headline.");
  });

  it("keeps a real severity on open findings and clears texts on pass", () => {
    const r = base();
    applyEdits(r as never, [{ id: "SEO-B", why: "" }, { id: "SEO-C", why: "" }],
      { headline: "", edits: [edit("SEO-B", "fail", "none"), edit("SEO-C", "pass", "high")] });
    expect(r.findings[1]).toMatchObject({ status: "fail", severity: "medium" });
    expect(r.findings[2]).toMatchObject({ status: "pass", severity: "none" });
    expect(r.findings[2]).not.toHaveProperty("impact");
  });

  it("numbers fix tasks by severity and merges findings that touch the same files", () => {
    const f = [
      { id: "A", status: "warn", severity: "low", fix: { files: ["app/layout.tsx"] } },
      { id: "B", status: "fail", severity: "critical", fix: { files: ["public/robots.txt"] } },
      { id: "C", status: "fail", severity: "high", fix: { files: ["app/layout.tsx"] } },
      { id: "D", status: "pass", severity: "none" },
    ];
    assignTaskIds(f as never);
    expect(f.map((x) => (x as { fix?: { task_id?: string } }).fix?.task_id)).toEqual(["T002", "T001", "T002", undefined]);
  });
});
