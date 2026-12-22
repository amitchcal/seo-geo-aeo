import { describe, expect, it } from "vitest";
import { filterRows, portfolioRows, type PortfolioSiteIn } from "@/lib/portfolio";

// Phase 8: the sites overview (agency dashboard) order and numbers.

const run = (id: string, day: number, status: string, scores: Record<string, number | null> = {}) => ({
  id, status, created_at: `2026-12-${String(day).padStart(2, "0")}T00:00:00Z`,
  audit_results: Object.entries(scores).map(([skill, score]) => ({ skill, score })),
});
const site = (id: string, label: string, runs: ReturnType<typeof run>[], schedule: PortfolioSiteIn["schedule"] = null): PortfolioSiteIn =>
  ({ id, label, url: `https://${id}.example.com/`, audit_runs: runs, schedule });

describe("portfolioRows", () => {
  const rows = portfolioRows([
    site("good", "Good Co", [run("g1", 1, "done", { "seo-audit": 70 }), run("g2", 10, "done", { "seo-audit": 90, "aeo-audit": "80" as never })], { cadence: "weekly", enabled: true }),
    site("crit", "Crit Co", [run("c1", 5, "done", { "seo-audit": 85 })]),
    site("fail", "Fail Co", [run("f1", 2, "done", { "seo-audit": 60 }), run("f2", 12, "failed")]),
    site("weak", "Weak Co", [run("w1", 3, "done", { "seo-audit": 30 })]),
    site("new", "New Co", []),
  ], { c1: 2 });

  it("puts sites that need attention first", () => {
    expect(rows.map((r) => [r.id, r.attention])).toEqual([
      ["fail", "failed"], ["crit", "critical"], ["weak", "weak"], ["new", "never"], ["good", null],
    ]);
  });

  it("scores the latest finished audit and the change since the one before", () => {
    const good = rows.find((r) => r.id === "good")!;
    expect(good.score).toBe(85);
    expect(good.change).toBe(15);
    expect(good.schedule).toBe("Weekly");
    const fail = rows.find((r) => r.id === "fail")!;
    expect(fail.score).toBe(60);           // last finished audit still counts
    expect(fail.lastRun?.status).toBe("failed");
    expect(rows.find((r) => r.id === "crit")!.critical).toBe(2);
  });

  it("searches by name or address", () => {
    expect(filterRows(rows, "  CRIT ").map((r) => r.id)).toEqual(["crit"]);
    expect(filterRows(rows, "weak.example").map((r) => r.id)).toEqual(["weak"]);
    expect(filterRows(rows, "")).toHaveLength(5);
  });
});
