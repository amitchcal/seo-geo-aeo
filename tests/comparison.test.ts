import { describe, expect, it } from "vitest";
import { comparisonDetail, scoreTrend, type Finding, type Report } from "@/lib/results";

// Phase 6: the before-and-after view for a re-audit and the score trend.

const f = (id: string, over: Partial<Finding> = {}): Finding => ({
  id, category: "crawl", title: `Check ${id}`, status: "fail", severity: "medium", confidence: "high",
  affected_urls: [], affected_count: 3, ...over,
});

const rep = (findings: Finding[], score: number | null, comparison: Report["comparison"] = null): Report => ({
  audit: { skill: "seo-audit", run_id: "run-002", crawl: { pages_fetched: 20 } },
  score: { overall: score, categories: [] },
  summary: { headline: "h", counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0, pass: 0, not_assessed: 0 } },
  findings, comparison,
});

describe("comparisonDetail", () => {
  const previous = rep([f("SEO-001", { severity: "critical" }), f("SEO-002", { affected_count: 9 }), f("SEO-003", { status: "pass", severity: "none" })], 52);
  const current = rep(
    [f("SEO-001", { status: "pass", severity: "none" }), f("SEO-002", { affected_count: 4 }), f("SEO-003", { severity: "high" }), f("SEO-004", { severity: "low" })],
    71,
    { previous_run_id: "run-001", previous_score: 52, score_change: 19, fixed: ["SEO-001"], still_open: ["SEO-002"], regressed: ["SEO-003"], new: ["SEO-004"], not_comparable: [{ finding_id: "SEO-009" }] } as Report["comparison"],
  );

  it("names every item and keeps the old severity for fixed ones", () => {
    const d = comparisonDetail(current, previous)!;
    expect(d.previousRun).toBe("run-001");
    expect(d.scoreChange).toBe(19);
    expect(d.fixed).toEqual([{ id: "SEO-001", title: "Check SEO-001", severity: "critical" }]);
    expect(d.stillOpen[0]).toMatchObject({ id: "SEO-002", before: 9, after: 4 });
    expect(d.added.map((i) => i.id)).toEqual(["SEO-003", "SEO-004"]); // most severe first
    expect(d.added[0].regressed).toBe(true);
    expect(d.notComparable).toBe(1);
  });

  it("returns null for a first audit and copes without the old report", () => {
    expect(comparisonDetail(previous)).toBeNull();
    const d = comparisonDetail(current)!;
    expect(d.fixed[0].title).toBe("Check SEO-001");
    expect(d.stillOpen[0].before).toBeUndefined();
  });
});

describe("scoreTrend", () => {
  it("keeps finished runs only, oldest first, per audit", () => {
    const t = scoreTrend([
      { run_label: "run-003", created_at: "2026-12-20T00:00:00Z", status: "done", scores: { "seo-audit": 70, "aeo-audit": null } },
      { run_label: "run-002", created_at: "2026-12-10T00:00:00Z", status: "failed", scores: {} },
      { run_label: "run-001", created_at: "2026-12-01T00:00:00Z", status: "done", scores: { "seo-audit": 55, "aeo-audit": 40 } },
    ]);
    expect(t["seo-audit"].map((p) => p.score)).toEqual([55, 70]);
    expect(t["aeo-audit"].map((p) => p.runLabel)).toEqual(["run-001"]);
    expect(t["geo-audit"]).toEqual([]);
  });
});
