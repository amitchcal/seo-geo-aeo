import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { sampleReports, SKILLS_DIR } from "./helpers/sample-reports";
import { fixPlanMarkdown, reportMarkdown } from "@/lib/exports/markdown";
import { buildDownload, needsExportsFlag, parseDownload } from "@/lib/exports/download";
import { pdfSafe } from "@/lib/exports/pdf";
import type { Report } from "@/lib/results";

// Phase 5: fix plans and report exports built from real results of the sample site.

const run = promisify(execFile);
const ctx = { siteUrl: "http://public.test/", siteLabel: "Sample Studio", runLabel: "run-001", generatedAt: new Date("2027-01-13T10:00:00Z") };
let reports: Report[];
let dir: string;

beforeAll(async () => {
  reports = await sampleReports();
  dir = await mkdtemp(path.join(tmpdir(), "exports-"));
}, 120_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

const open = (r: Report) => r.findings.filter((f) => f.status === "fail" || f.status === "warn");

/** The skills' own report check: no outcome promises, no unfilled placeholders. */
async function skillsCheck(markdown: string): Promise<boolean> {
  const md = path.join(dir, `f${Math.random().toString(36).slice(2)}.md`);
  const res = path.join(dir, `r${Math.random().toString(36).slice(2)}.json`);
  await writeFile(md, markdown);
  await writeFile(res, JSON.stringify(reports[0]));
  try {
    await run("python3", [path.join(SKILLS_DIR, "shared", "scripts", "validate_result.py"), res, "--reports", md], { timeout: 20_000 });
    return true;
  } catch (e) {
    console.error((e as { stdout?: string }).stdout);
    return false;
  }
}

describe("report.md", () => {
  it("follows the template and passes the skills' report check", async () => {
    const md = reportMarkdown(reports[0], ctx);
    expect(md).toMatch(/^# SEO audit: public\.test/);
    expect(md).toContain("| Score | **");
    expect(md).toContain("No audit can guarantee rankings");
    for (const f of open(reports[0])) expect(md).toContain(`### ${f.id} ·`);
    expect(await skillsCheck(md)).toBe(true);
  });
});

describe("FIXPLAN.md", () => {
  it("combined plan covers every open issue across audits, with prefixed task ids", async () => {
    const md = fixPlanMarkdown(reports, ctx);
    expect(md).toMatch(/^# FIXPLAN: Combined · public\.test · run-001/);
    expect(md).toContain("Claude Code, Codex or Cursor");
    expect(md).toContain("seo-geo-aeo-fixes-2027-01-13");
    for (const r of reports) for (const f of open(r)) expect(md).toContain(f.id);
    expect(md).toMatch(/### (SEO|AEO|GEO)-T\d{3} ·/);
    expect(await skillsCheck(md)).toBe(true);
  });

  it("a single-audit plan lists only that audit's issues", () => {
    const geo = reports.find((r) => r.audit.skill === "geo-audit")!;
    const md = fixPlanMarkdown([geo], ctx);
    expect(md).toMatch(/^# FIXPLAN: GEO/);
    const seoOnly = open(reports[0]).map((f) => f.id).filter((id) => id.startsWith("SEO-"));
    for (const id of seoOnly) expect(md).not.toContain(`**Findings:** ${id}`);
  });

  it("findings that touch the same files are one task", () => {
    const md = fixPlanMarkdown([reports[0]], ctx);
    const tasks = md.match(/^### T\d{3} ·/gm) ?? [];
    expect(open(reports[0]).length).toBeGreaterThan(0);
    expect(tasks.length).toBe(1); // the simulated reviewer puts every fix in app/layout.tsx
  });

  it("keeps table cells on one line even when text has pipes and line breaks", () => {
    const r = structuredClone(reports[0]);
    const f = open(r)[0];
    f.recommendation = "Step one | step two\nstep three";
    const md = fixPlanMarkdown([r], ctx);
    expect(md).toContain("Step one \\| step two step three");
  });
});

describe("downloads", () => {
  it("accepts only known kinds and scopes", () => {
    expect(parseDownload("fixplan", "all")).toEqual({ kind: "fixplan", scope: "all" });
    expect(parseDownload(null, null)).toEqual({ kind: "fixplan", scope: "all" });
    expect(parseDownload("exe", "all")).toBeNull();
    expect(parseDownload("pdf", "../../etc")).toBeNull();
  });

  it("gates report exports by plan but never the fix plan", () => {
    expect(needsExportsFlag("fixplan")).toBe(false);
    expect(needsExportsFlag("pdf")).toBe(true);
    expect(needsExportsFlag("report")).toBe(true);
  });

  it("names files plainly and refuses an audit that wasn't in the run", async () => {
    const fp = await buildDownload(reports, "fixplan", "all", ctx);
    expect(fp).toMatchObject({ filename: "FIXPLAN-public.test-run-001-all.md", contentType: "text/markdown; charset=utf-8" });
    const one = await buildDownload([reports[0]], "report", "seo-audit", ctx);
    expect(one?.filename).toBe("report-public.test-run-001-seo.md");
    expect(await buildDownload([reports[0]], "fixplan", "geo-audit", ctx)).toBeNull();
  });

  it("builds a real PDF", async () => {
    const pdf = await buildDownload(reports, "pdf", "all", ctx);
    expect(pdf?.contentType).toBe("application/pdf");
    const buf = pdf!.body as Buffer;
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(buf.length).toBeGreaterThan(3000);
  }, 30_000);

  it("keeps PDF text within the built-in fonts", () => {
    expect(pdfSafe("It’s “fine” — ₹1,499 → next… 中文")).toBe('It\'s "fine" - Rs 1,499 -> next... ');
  });
});
