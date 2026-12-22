import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { days, newWorkspace, pool, rpc, setPlan } from "./helpers/db";
import { startFixtureSite } from "./helpers/fixture-site";
import { plainReviewer } from "./helpers/sample-reports";
import { addSite } from "@/lib/sites";
import { startRun } from "@/lib/runs";
import { getEntitlement } from "@/lib/licensing/entitlements";
import { messageFor } from "@/lib/licensing/messages";
import { isBlockedAddress } from "@/lib/net/ssrf";
import { processRun } from "@/worker/process-run";
import { changeSummary, comparisonDetail, overallScore, topPriorities, type Report } from "@/lib/results";
import { buildDownload, needsExportsFlag } from "@/lib/exports/download";
import { runDueSchedules, saveSchedule } from "@/lib/schedules";
import { notifyRunFinished } from "@/lib/notify";
import { portfolioRows } from "@/lib/portfolio";
import type { Email } from "@/lib/email/mailer";

// T-04: the whole customer journey, start to finish, on the real database and the real
// audit pipeline (crawl of a local sample site through the egress proxy). Only Claude's
// review is simulated. Writes its outputs to WALKTHROUGH_OUT when set, for the report.

let site: Awaited<ReturnType<typeof startFixtureSite>>;
beforeAll(async () => { site = await startFixtureSite(); });
afterAll(async () => { site.server.close(); await pool.end(); });

const OUT = process.env.WALKTHROUGH_OUT;
const save = (name: string, data: unknown) => {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${name}`, typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2));
};

const runOpts = {
  reviewer: plainReviewer, finalAttempt: true, delaySeconds: 0.5, skipNetworkExtras: true,
  proxyOptions: {
    resolve: async (h: string) => (h === "public.test" ? ["127.0.0.1"] : ["10.0.0.8"]),
    isBlocked: (ip: string) => (ip === "127.0.0.1" ? false : isBlockedAddress(ip)),
    dialPort: () => site.port,
  },
};
const reportsOf = async (runId: string) =>
  (await pool.query("select report from audit_results where run_id = $1", [runId])).rows.map((r) => r.report as Report);

describe("T-04 walkthrough", () => {
  it("trial: sign up, add a site, run all three audits, read results, download the fix plan, hit the limit", async () => {
    const w = await newWorkspace();
    expect(w.trial).toBe(true);
    const ent = await getEntitlement(rpc, w.org);
    expect(ent).toMatchObject({ plan_code: "trial", sites: 1, runs_per_month: 1, exports: false });

    const s = await addSite(rpc, { orgId: w.org, userId: w.user, url: "http://public.test/", label: "Sample Studio", checkReachable: false, resolve: async () => ["93.184.216.34"] });
    if (!s.ok) throw new Error(s.message);
    const second = await addSite(rpc, { orgId: w.org, userId: w.user, url: "https://another.example.com/", checkReachable: false, resolve: async () => ["93.184.216.34"] });
    expect(second.ok).toBe(false);

    const r1 = await startRun(rpc, { orgId: w.org, userId: w.user, siteId: s.siteId, skills: ["seo-audit", "aeo-audit", "geo-audit"] });
    if (!r1.ok) throw new Error(r1.reason);
    const events: string[] = [];
    const res = await processRun(rpc, r1.runId, runOpts);
    expect(res.status).toBe("done");
    for (const e of (await pool.query("select stage from run_events where run_id = $1 order by at, id", [r1.runId])).rows) events.push(e.stage);
    expect(events[0]).toBe("queued");
    expect(events.at(-1)).toBe("done");

    const reports = await reportsOf(r1.runId);
    expect(reports).toHaveLength(3);
    const overall = overallScore(reports);
    expect(overall).not.toBeNull();
    const top = topPriorities(reports);
    expect(top.length).toBeGreaterThan(0);
    expect(top.length).toBeLessThanOrEqual(5);
    save("run-001.json", reports);

    // Fix plans come with every plan; report exports follow the exports flag (off on trial).
    const ctx = { siteUrl: "http://public.test/", siteLabel: "Sample Studio", runLabel: r1.runLabel, generatedAt: new Date() };
    const plan = await buildDownload(reports, "fixplan", "all", ctx);
    expect(plan?.filename).toMatch(/^FIXPLAN-public\.test-run-001-all\.md$/);
    expect(String(plan?.body)).toContain("Claude Code");
    save("FIXPLAN-run-001.md", plan!.body);
    expect(needsExportsFlag("pdf") && !ent.exports).toBe(true);

    // The trial's one audit is used: the next start is refused with a next step.
    const again = await startRun(rpc, { orgId: w.org, userId: w.user, siteId: s.siteId, skills: ["seo-audit"] });
    expect(again.ok).toBe(false);
    const msg = messageFor((again as { reason: string }).reason, { used: 1, limit: 1 });
    expect(msg.action.href).toBe("/settings/plan");
    save("limit-message.json", msg);

    // The parent product moves the workspace to Growth: exports, 5 sites, weekly schedules.
    await setPlan(w.org, "growth", "active", days(-1), null, "parent");
    const growth = await getEntitlement(rpc, w.org);
    expect(growth).toMatchObject({ plan_code: "growth", exports: true, schedule_cadence: "weekly" });
    const pdf = await buildDownload(reports, "pdf", "all", ctx);
    expect(Buffer.isBuffer(pdf?.body) && (pdf!.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
    save("report-run-001.pdf", pdf!.body);

    // Re-run: the before-and-after view compares with run-001.
    const r2 = await startRun(rpc, { orgId: w.org, userId: w.user, siteId: s.siteId, skills: ["seo-audit", "aeo-audit", "geo-audit"] });
    if (!r2.ok) throw new Error(r2.reason);
    expect((await processRun(rpc, r2.runId, runOpts)).status).toBe("done");
    const reports2 = await reportsOf(r2.runId);
    const details = reports2.map((r) => comparisonDetail(r, reports.find((p) => p.audit.skill === r.audit.skill)));
    expect(details.every((d) => d && d.previousRun === "run-001")).toBe(true);
    expect(reports2.map(changeSummary).every((t) => t !== null)).toBe(true);
    save("run-002.json", reports2);
    save("run-001-reports-for-compare.json", reports);

    // Weekly schedule with the summary email; the tick starts it, the worker runs it, the email goes once.
    await pool.query("update auth.users set email = 'owner@sample.test' where id = $1", [w.user]);
    const sch = await saveSchedule(rpc, { orgId: w.org, userId: w.user, siteId: s.siteId, cadence: "weekly", skills: ["seo-audit", "aeo-audit", "geo-audit"], notify: true });
    expect(sch.ok).toBe(true);
    await pool.query("update schedules set next_run_at = now() - interval '1 minute' where site_id = $1", [s.siteId]);
    const enqueued: string[] = [];
    const tick = await runDueSchedules(rpc, { enqueue: async (_db, id) => { enqueued.push(id); return true; } });
    expect(tick.started).toHaveLength(1);
    expect((await processRun(rpc, enqueued[0], runOpts)).status).toBe("done");
    const sent: Email[] = [];
    const outcome = await notifyRunFinished(rpc, enqueued[0], {
      mailer: { send: async (e) => { sent.push(e); return { ok: true, id: "test" }; } },
      loadRun: async (id) => ({ run_id: id, site_id: s.siteId, site_label: "Sample Studio", site_url: "http://public.test/", run_label: "run-003", status: "done", error_code: null, cadence: "weekly", baseline_run_id: r2.runId }),
      loadReports: reportsOf,
    });
    expect(outcome).toBe("sent");
    expect(sent[0].to).toEqual(["owner@sample.test"]);
    expect(sent[0].subject).toMatch(/^Sample Studio: score \d+/);
    save("summary-email.html", sent[0].html);
    save("summary-email.txt", `${sent[0].subject}\n\n${sent[0].text}`);

    // The sites overview shows the site with its score and schedule.
    const { rows: siteRows } = await pool.query(
      `select s.id, s.label, s.url,
              coalesce((select json_agg(json_build_object('id', r.id, 'status', r.status, 'created_at', r.created_at,
                 'audit_results', (select coalesce(json_agg(json_build_object('skill', a.skill, 'score', a.score)), '[]') from audit_results a where a.run_id = r.id)))
                 from audit_runs r where r.site_id = s.id), '[]') as audit_runs
         from sites s where s.org_id = $1`, [w.org]);
    const rows = portfolioRows(siteRows.map((x) => ({ ...x, audit_runs: x.audit_runs.map((r: { created_at: string }) => ({ ...r, created_at: new Date(r.created_at).toISOString() })), schedule: { cadence: "weekly", enabled: true } })));
    expect(rows[0]).toMatchObject({ label: "Sample Studio", schedule: "Weekly" });
    expect(rows[0].score).not.toBeNull();

    // Usage: trial run + 2 growth-period runs counted, cost recorded per run.
    const { rows: costs } = await pool.query("select run_label, trigger, status, input_tokens, usd_cost::float from audit_runs where site_id = $1 order by created_at", [s.siteId]);
    expect(costs.map((c) => [c.run_label, c.trigger, c.status])).toEqual([["run-001", "manual", "done"], ["run-002", "manual", "done"], ["run-003", "schedule", "done"]]);
    save("runs.json", costs);
  }, 240_000);
});
