/* eslint-disable @typescript-eslint/no-explicit-any -- tests mutate loosely typed report JSON on purpose */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { startFixtureSite } from "./helpers/fixture-site";
import { isBlockedAddress } from "@/lib/net/ssrf";
import { validateReport } from "@/lib/report-schema";
import { startEgressProxy } from "@/worker/egress-proxy";
import { runPipeline } from "@/worker/pipeline";
import type { Reviewer } from "@/worker/reviewer";

// T-03: audit result schema validation. A real report is produced from the sample site,
// then broken in specific ways; both the app's check and the skills' own validator must refuse it.

const run = promisify(execFile);
const SKILLS = path.resolve(__dirname, "..", "skills");
let report: Record<string, any>;
let dir: string;

const reviewer: Reviewer = {
  async review(req) {
    return {
      model: "claude-opus-5-6",
      usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 },
      output: {
        headline: "Search engines can read most pages; a few tags need attention.",
        edits: req.mustReview.map((m) => {
          const f = (req.findings as any[]).find((x) => x.id === m.id);
          const open = f.status === "fail" || f.status === "warn";
          return { id: m.id, status: f.status, severity: open && f.severity === "none" ? "low" : f.severity, confidence: "medium",
                   impact: open ? "Weakens how clearly the page can be read." : null, recommendation: open ? "Add the missing element to the template." : null, fix: null };
        }),
      },
    };
  },
};

beforeAll(async () => {
  const site = await startFixtureSite();
  const proxy = await startEgressProxy({
    resolve: async (h) => (h === "public.test" ? ["127.0.0.1"] : ["10.0.0.1"]),
    isBlocked: (ip) => (ip === "127.0.0.1" ? false : isBlockedAddress(ip)),
    dialPort: () => site.port,
  });
  try {
    const out = await runPipeline(
      { url: "http://public.test/", skills: ["seo"], runLabel: "run-001", maxPages: 10, delaySeconds: 0.5, skipNetworkExtras: true },
      { reviewer, proxyUrl: proxy.url, skillsDir: SKILLS },
    );
    report = out.reports[0] as Record<string, any>;
  } finally {
    await proxy.close();
    site.server.close();
  }
  dir = await mkdtemp(path.join(tmpdir(), "schema-"));
}, 120_000);

afterAll(() => rm(dir, { recursive: true, force: true }));

const clone = () => structuredClone(report);

/** Runs the skills' own validator (validate_result.py) on a report. */
async function pythonValidate(r: unknown): Promise<boolean> {
  const p = path.join(dir, `r${Math.random().toString(36).slice(2)}.json`);
  await writeFile(p, JSON.stringify(r));
  try {
    await run("python3", [path.join(SKILLS, "shared", "scripts", "validate_result.py"), p], { timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

describe("audit result schema", () => {
  it("a finished report passes both validators", async () => {
    expect(validateReport(report, SKILLS)).toEqual([]);
    expect(await pythonValidate(report)).toBe(true);
    expect(report.score.overall).toBeGreaterThanOrEqual(0);
  });

  const broken: [string, (r: Record<string, any>) => void][] = [
    ["a finding without evidence", (r) => { delete r.findings[0].evidence; }],
    ["an unknown status", (r) => { r.findings[0].status = "maybe"; }],
    ["a draft text left in", (r) => { const f = r.findings.find((x: any) => x.status === "fail" || x.status === "warn") ?? r.findings[0]; f.status = "fail"; f.severity = "low"; f.impact = "DRAFT: explain"; f.recommendation = "x"; }],
    ["a draft headline", (r) => { r.summary.headline = "DRAFT headline: replace"; }],
    ["a score above 100", (r) => { r.score.overall = 140; }],
    ["a wrong schema version", (r) => { r.schema_version = "9.9.9"; }],
    ["more than 50 affected URLs listed", (r) => { r.findings[0].affected_urls = Array.from({ length: 51 }, (_, i) => `http://public.test/p${i}`); }],
    ["an extra field the schema does not allow", (r) => { r.findings[0].secret_note = "x"; }],
    ["a missing disclaimer", (r) => { delete r.disclaimer; }],
  ];

  it.each(broken)("refuses %s (app check)", (_name, breakIt) => {
    const r = clone();
    breakIt(r);
    expect(validateReport(r, SKILLS).length).toBeGreaterThan(0);
  });

  it.each(broken)("refuses %s (skills' validator)", async (_name, breakIt) => {
    const r = clone();
    breakIt(r);
    expect(await pythonValidate(r)).toBe(false);
  });
});
