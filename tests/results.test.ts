import { describe, expect, it } from "vitest";
import {
  categoryLabel, changeSummary, coverageNote, coverageOf, deduction, isPartial, groupFindings, overallScore, progressState, scoreBand, topPriorities,
  type Finding, type Report, type SkillName,
} from "@/lib/results";

// Phase 4: the numbers and order the results screens show.

const f = (id: string, over: Partial<Finding> = {}): Finding => ({
  id, category: "crawl", title: `Check ${id}`, status: "fail", severity: "medium", confidence: "high",
  affected_urls: [], affected_count: 0, ...over,
});

const report = (skill: SkillName, score: number | null, findings: Finding[], pages = 100, comparison: Report["comparison"] = null): Report => ({
  audit: { skill, run_id: "run-001", crawl: { pages_fetched: pages } },
  score: { overall: score, categories: [] },
  summary: { headline: "A plain headline for the test.", counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0, pass: 0, not_assessed: 0 } },
  findings, comparison,
});

describe("scores", () => {
  it("averages only the audits that produced a score", () => {
    expect(overallScore([report("seo-audit", 80, []), report("aeo-audit", 61, []), report("geo-audit", null, [])])).toBe(70.5);
    expect(overallScore([report("seo-audit", null, [])])).toBeNull();
  });

  it("marks an audit partial when buyers' questions were never checked, and does not count checks that don't apply", () => {
    const na = (id: string, code: string) => f(id, { status: "not_assessed", severity: "none", not_assessed_reason: { code, detail: "" } });
    const pass = f("P", { status: "pass", severity: "none" });
    const aeo = report("aeo-audit", 100, [pass, na("AEO-ANSWER-COVERAGE", "input_missing"), na("AEO-SCHEMA-HOWTO", "not_applicable")]);
    expect(coverageOf(aeo)).toEqual({ checks_run: 1, checks_applicable: 2, partial: true, missing_required: ["AEO-ANSWER-COVERAGE"], not_run: ["AEO-ANSWER-COVERAGE"] });
    expect(coverageNote(aeo)).toMatch(/^Partial: 1 of 2 checks did not run, including/);
    expect(isPartial([report("seo-audit", 90, [pass]), aeo])).toBe(true);
    expect(coverageNote(report("seo-audit", 90, [pass, na("X", "not_applicable")]))).toBeNull();
  });

  it("puts a plain word on each score", () => {
    expect(scoreBand(92).label).toBe("Strong");
    expect(scoreBand(80).tone).toBe("good");
    expect(scoreBand(79.9).label).toBe("Needs work");
    expect(scoreBand(49).tone).toBe("poor");
    expect(scoreBand(null).label).toBe("Not enough data");
  });

  it("weighs issues the same way the score does (scoring.md)", () => {
    expect(deduction(f("a", { severity: "critical" }), 100)).toBe(60);                           // site-wide
    expect(deduction(f("b", { severity: "high", affected_count: 10 }), 100)).toBeCloseTo(21);     // 10% -> 0.7
    expect(deduction(f("c", { severity: "high", affected_count: 2, status: "warn", confidence: "medium" }), 100)).toBeCloseTo(30 * 0.4 * 0.75 * 0.6);
    expect(deduction(f("d", { status: "pass", severity: "none" }), 100)).toBe(0);
  });
});

describe("top priorities", () => {
  const reports = [
    report("seo-audit", 50, [
      f("SEO-1", { severity: "low" }),
      f("SEO-2", { severity: "critical" }),
      f("SEO-3", { severity: "high", affected_count: 3 }),
      f("SEO-4", { status: "pass", severity: "none" }),
      f("SEO-5", { status: "not_assessed", severity: "none" }),
    ]),
    report("geo-audit", 70, [f("GEO-1", { severity: "high" }), f("GEO-2", { severity: "info" }), f("GEO-3", { severity: "medium" })]),
  ];

  it("lists the five open issues that cost the most points, across audits", () => {
    const top = topPriorities(reports);
    expect(top.map((p) => p.id)).toEqual(["SEO-2", "GEO-1", "GEO-3", "SEO-3", "SEO-1"]);
    expect(top[1].skill).toBe("geo-audit");
  });

  it("never lists passed or unchecked items", () => {
    const ids = topPriorities(reports, 50).map((p) => p.id);
    expect(ids).not.toContain("SEO-4");
    expect(ids).not.toContain("SEO-5");
    expect(ids).toContain("GEO-2"); // info-level issues still appear at the end of a long list
  });

  it("is empty when everything passed", () => {
    expect(topPriorities([report("seo-audit", 100, [f("x", { status: "pass", severity: "none" })])])).toEqual([]);
  });
});

describe("findings list", () => {
  it("groups by category, open issues first and most severe first", () => {
    const groups = groupFindings(report("seo-audit", 60, [
      f("A", { category: "onpage", status: "pass", severity: "none" }),
      f("B", { category: "crawl", severity: "low" }),
      f("C", { category: "crawl", severity: "critical" }),
      f("D", { category: "onpage", status: "not_assessed", severity: "none" }),
    ]));
    expect(groups.map((g) => g.category)).toEqual(["crawl", "onpage"]);
    expect(groups[0].open.map((x) => x.id)).toEqual(["C", "B"]);
    expect(groups[1]).toMatchObject({ open: [], passed: [{ id: "A" }], notAssessed: [{ id: "D" }] });
  });

  it("names categories in plain words", () => {
    expect(categoryLabel("crawl")).toBe("Crawling and indexing");
    expect(categoryLabel("voice_local")).toBe("Voice and local search");
    expect(categoryLabel("brand_new_area")).toBe("Brand new area");
  });
});

describe("re-audit summary and progress", () => {
  it("counts fixed, open and new (regressions count as new problems)", () => {
    const r = report("seo-audit", 72, [], 100, { score_change: 6.5, fixed: ["A", "B"], still_open: ["C"], new: ["D"], regressed: ["E"] });
    expect(changeSummary(r)).toEqual({ fixed: 2, open: 1, added: 2, scoreChange: 6.5 });
    expect(changeSummary(report("seo-audit", 72, []))).toBeNull();
  });

  it("maps run status to the visible steps", () => {
    expect(progressState("queued")).toMatchObject({ step: 0, finished: false });
    expect(progressState("scoring")).toMatchObject({ step: 3 });
    expect(progressState("done")).toMatchObject({ finished: true, failed: false });
    expect(progressState("failed")).toMatchObject({ finished: true, failed: true });
  });
});
