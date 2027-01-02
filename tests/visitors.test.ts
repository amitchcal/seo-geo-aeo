import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { days, newWorkspace, pool, rpc, setPlan } from "./helpers/db";
import { addSite } from "@/lib/sites";
import { startRun } from "@/lib/runs";
import { isBlockedAddress } from "@/lib/net/ssrf";
import { applyMarks, type StoredMark } from "@/lib/marks";
import { changeSummary, groupFindings, openCount, topPriorities, type Finding, type Report } from "@/lib/results";
import { fixPlanMarkdown, reportMarkdown } from "@/lib/exports/markdown";
import { tidyReport, VISITORS, type VisitorKey, type VisitorReport } from "@/lib/visitors";
import { pagesToShoot, saveScreens } from "@/worker/screens";
import { processVisitorReview, VisitorError, type VisitorReader } from "@/worker/visitors";

const chromiumPath = [process.env.CHROMIUM_PATH, "/opt/pw-browsers/chromium", "/usr/bin/chromium"].find((p) => p && existsSync(p));

let server: Server, port: number;
const agents = new Set<string>();
const direct: string[] = []; // requests that reached the server by its private address, bypassing the proxy
beforeAll(async () => {
  server = createServer((req, res) => {
    if (!/\.test$/.test(req.headers.host ?? "")) { direct.push(req.url ?? ""); res.end("secret"); return; }
    agents.add(req.headers["user-agent"] ?? "");
    if (req.url === "/broken") { res.writeHead(500).end("no"); return; }
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><meta name=viewport content="width=device-width"><h1>Page ${req.url}</h1>
      <img src="http://127.0.0.1:${port}/img"><img src="http://localhost:${port}/img2"><iframe src="http://127.0.0.1:${port}/frame"></iframe>
      <script>fetch("http://127.0.0.1:${port}/fetch",{mode:"no-cors"}).catch(()=>{});alert(1)</script>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => { server.close(); await pool.end(); });

const deps = () => ({
  executablePath: chromiumPath, settleMs: 200,
  proxyOptions: {
    resolve: async (h: string) => (h === "public.test" ? ["127.0.0.1"] : ["10.0.0.8"]),
    isBlocked: (ip: string) => (ip === "127.0.0.1" ? false : isBlockedAddress(ip)),
    dialPort: () => port,
  },
});

const finding = (id: string, over: Partial<Finding> = {}): Finding => ({
  id, category: "crawl", title: `Check ${id}`, status: "fail", severity: "medium", confidence: "high", affected_urls: [], affected_count: 2, ...over,
});
const report = (findings: Finding[], comparison: Report["comparison"] = null): Report => ({
  audit: { skill: "seo-audit", run_id: "run-001", crawl: { pages_fetched: 10 } }, score: { overall: 70, categories: [] },
  summary: { headline: "Headline.", counts: { critical: 0, high: 0, medium: 2, low: 0, info: 0, pass: 0, not_assessed: 0 } }, findings, comparison,
});

async function finishedRun() {
  const w = await newWorkspace();
  await setPlan(w.org, "growth", "active", days(-1), null);
  const s = await addSite(rpc, { orgId: w.org, userId: w.user, url: "http://public.test/", checkReachable: false, resolve: async () => ["93.184.216.34"] });
  if (!s.ok) throw new Error(s.message);
  const again = async () => {
    const r = await startRun(rpc, { orgId: w.org, userId: w.user, siteId: s.siteId, skills: ["seo-audit"] });
    if (!r.ok) throw new Error(r.reason);
    await pool.query("update audit_runs set status = 'done' where id = $1", [r.runId]);
    await pool.query(`insert into findings(run_id, skill, check_id, category, title, status, severity, evidence_method, affected_urls, affected_count)
      values ($1, 'seo-audit', 'SEO-A', 'crawl', 'A', 'fail', 'medium', 'html', '{http://public.test/a,http://public.test/broken}', 2), ($1, 'seo-audit', 'SEO-B', 'crawl', 'B', 'warn', 'low', 'html', '{http://public.test/a}', 1),
             ($1, 'seo-audit', 'SEO-OK', 'crawl', 'OK', 'pass', 'none', 'html', '{}', 0)`, [r.runId]);
    return r.runId;
  };
  return { ...w, siteId: s.siteId, runId: await again(), again };
}
const mark = (w: { org: string; user: string; runId: string }, check: string, kind: string | null, note: string | null = null) =>
  rpc.call<{ mark_finding: boolean }>("mark_finding", { p_org: w.org, p_user: w.user, p_run: w.runId, p_check: check, p_kind: kind, p_note: note }).then((r) => r[0].mark_finding);
const marksOf = async (site: string) => (await pool.query("select * from finding_marks where site_id = $1 order by check_id", [site])).rows as StoredMark[];

describe("accepted issues and false alarms", () => {
  const marks = (over: Partial<StoredMark> = {}): StoredMark[] => [{ check_id: "SEO-A", kind: "accepted", note: "By design | ok", marked_at: "2027-01-01", severity: "medium", affected_count: 2, ...over }];

  it("leaves the to-do lists, counts and fix plans, and says so in the exports", () => {
    const [r] = applyMarks([report([finding("SEO-A"), finding("SEO-B")], { still_open: ["SEO-A", "SEO-B"] })], marks());
    expect(openCount(r)).toBe(1);
    expect(topPriorities([r]).map((p) => p.id)).toEqual(["SEO-B"]);
    expect(groupFindings(r)[0]).toMatchObject({ open: [{ id: "SEO-B" }], marked: [{ id: "SEO-A" }] });
    expect(changeSummary(r)).toMatchObject({ open: 1 });
    expect(r.score.overall).toBe(70);
    const ctx = { siteUrl: "https://public.test/", siteLabel: "T" };
    const plan = fixPlanMarkdown([r], ctx);
    expect(plan).not.toContain("### T-SEO-A");
    expect(plan).toContain("| SEO-A | Accepted by the owner: By design \\| ok. Do not change. |");
    expect(reportMarkdown(r, ctx)).toContain("## Accepted or marked as a false alarm");
  });

  it("comes back when it gets more serious or spreads, and never touches a passed check", () => {
    for (const worse of [{ severity: "high" as const }, { affected_count: 3 }]) {
      const [r] = applyMarks([report([finding("SEO-A", worse)])], marks());
      expect(r.findings[0]).toMatchObject({ markOutgrown: "accepted" });
      expect(openCount(r)).toBe(1);
    }
    expect(applyMarks([report([finding("SEO-A", { status: "pass", severity: "none" })])], marks())[0].findings[0].mark).toBeUndefined();
  });

  it("is saved per site from the stored finding, and only for the workspace's own members and open issues", async () => {
    const w = await finishedRun(), other = await finishedRun();
    expect(await mark(w, "SEO-A", "false_alarm", "  not ours ")).toBe(true);
    expect(await marksOf(w.siteId)).toMatchObject([{ check_id: "SEO-A", kind: "false_alarm", note: "not ours", severity: "medium", affected_count: 2 }]);
    expect(await mark(w, "SEO-OK", "accepted")).toBe(false);
    expect(await mark(w, "SEO-A", "nonsense")).toBe(false);
    expect(await mark({ ...other, runId: w.runId }, "SEO-A", null)).toBe(false);       // another workspace's run
    expect(await mark({ ...w, user: other.user }, "SEO-A", null)).toBe(false);          // not a member
    expect(await marksOf(w.siteId)).toHaveLength(1);
    expect(await mark(w, "SEO-A", null)).toBe(true);
    expect(await marksOf(w.siteId)).toHaveLength(0);
  });
});

describe("pages to photograph", () => {
  it("takes the home page, then other pages of the same site, without repeats or files", () => {
    expect(pagesToShoot("https://www.a.com/", ["https://a.com", "https://a.com/x", "https://evil.com/", "https://a.com/f.pdf", "javascript:1", "https://www.a.com/x/", "https://a.com/y", "https://a.com/z"]))
      .toEqual(["https://www.a.com/", "https://a.com/x", "https://a.com/y"]);
  });
});

const KEYS = Object.keys(VISITORS) as VisitorKey[];
const answer = (keys = KEYS): VisitorReport => ({ summary: "S", reviews: [...keys].reverse().map((visitor) => ({ visitor, outcome: "unsure", impression: "Hm", works: [], problems: [{ page: 2, issue: "i", change: "c" }, { page: 9, issue: "x", change: "c" }] })) });

describe("visitor report", () => {
  it("keeps our order, drops pages that were never shown, and refuses a missing visitor", () => {
    const r = tidyReport(answer(), ["http://a/", "http://b/"])!;
    expect(r.reviews.map((x) => x.visitor)).toEqual(KEYS);
    expect(r.reviews[0].problems).toEqual([{ url: "http://b/", issue: "i", change: "c" }]);
    expect(tidyReport(answer(KEYS.slice(1)), ["http://a/"])).toBeNull();
  });
});

describe.skipIf(!chromiumPath)("screenshots and visitor reviews with a real browser", () => {
  const reader = (review: VisitorReader["review"]): VisitorReader => ({ cost: () => 0.05, review });
  const start = (w: { org: string; user: string; runId: string }) =>
    rpc.call<{ ok: boolean; reason: string; review_id: string }>("start_visitor_review", { p_org: w.org, p_user: w.user, p_run: w.runId }).then((r) => r[0]);

  it("photographs each page on both devices, skips one that errors, and never reaches a private address", async () => {
    const w = await finishedRun();
    const skipped: string[] = [];
    expect(await saveScreens(rpc, w.runId, { ...deps(), onSkip: (url, device, why) => skipped.push(`${url} ${device} ${why}`) })).toBe(4); // home and /a
    expect(skipped).toEqual(["http://public.test/broken desktop status 500", "http://public.test/broken phone status 500"]);
    expect(agents.size).toBe(2);
    for (const a of agents) expect(a).toContain("SiteAuditBot/1.0"); // says who it is
    const { rows } = await pool.query("select position, device, url, image, page_text from run_screens where run_id = $1 order by position, device", [w.runId]);
    expect(rows.map((r) => [r.position, r.device, r.url])).toEqual([[1, "desktop", "http://public.test/"], [1, "phone", "http://public.test/"], [2, "desktop", "http://public.test/a"], [2, "phone", "http://public.test/a"]]);
    for (const r of rows) expect(r.image.subarray(0, 3).toString("hex")).toBe("ffd8ff"); // a JPEG
    expect(rows[2].page_text).toContain("Page /a");
    expect(direct).toEqual([]);
    expect(await saveScreens(rpc, w.runId, deps())).toBe(0); // not taken twice
  }, 60_000);

  it("keeps pictures for the three newest audits of a site", async () => {
    const w = await finishedRun();
    const shot = [{ position: 1, device: "phone", url: "http://public.test/", image: "/9j/", page_text: "" }];
    const runs = [w.runId, await w.again(), await w.again(), await w.again()];
    for (const r of runs) await rpc.call("save_run_screens", { p_run: r, p_screens: shot });
    const { rows } = await pool.query("select run_id from run_screens where org_id = $1", [w.org]);
    expect(rows.map((r) => r.run_id).sort()).toEqual(runs.slice(1).sort());
  });

  it("takes missing screenshots, saves the review with its cost, and runs one at a time", async () => {
    const w = await finishedRun();
    const s = await start(w);
    expect(s.ok).toBe(true);
    expect(await start(w)).toMatchObject({ ok: false, reason: "busy" });
    let seen = 0;
    const res = await processVisitorReview(rpc, s.review_id, { ...deps(), reader: reader(async (shots) => { seen = shots.length; return answer(); }) });
    expect(res).toEqual({ status: "done" });
    expect(seen).toBe(4);
    const { rows: [v] } = await pool.query("select * from visitor_reviews where id = $1", [s.review_id]);
    expect(v).toMatchObject({ status: "done", usd_cost: "0.0500" });
    expect(v.report.reviews[0].problems).toEqual([{ url: "http://public.test/a", issue: "i", change: "c" }]);
    expect(await processVisitorReview(rpc, s.review_id, { ...deps(), reader: reader(async () => answer()) })).toEqual({ status: "skipped" });

    const again = await start(w);
    expect(await processVisitorReview(rpc, again.review_id, { ...deps(), reader: reader(async () => { throw new VisitorError("assistant_failed", "x"); }) })).toMatchObject({ status: "failed", code: "assistant_failed" });
  }, 60_000);

  it("the new functions and tables are closed to signed-in users", async () => {
    const c = await pool.connect();
    try {
      await c.query("set role authenticated");
      await expect(c.query("select audit.mark_finding(null, null, null, null, null)")).rejects.toThrow(/permission denied/);
      await expect(c.query("select * from audit.read_run_screens(gen_random_uuid())")).rejects.toThrow(/permission denied/);
      await expect(c.query("delete from audit.finding_marks")).rejects.toThrow(/permission denied/);
      expect((await c.query("select * from audit.run_screens")).rows).toEqual([]); // rows of other workspaces stay hidden
    } finally { await c.query("reset role"); c.release(); }
  });
});
