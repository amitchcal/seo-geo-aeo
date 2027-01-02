import { afterAll, describe, expect, it, vi } from "vitest";
import { days, newUser, newWorkspace, pool, rpc, setPlan } from "./helpers/db";
import { addSite } from "@/lib/sites";
import { runDueSchedules, saveSchedule, skipReasonText } from "@/lib/schedules";
import { notifyRunFinished, type NotifyDeps } from "@/lib/notify";
import { resendMailer, type Email } from "@/lib/email/mailer";
import { runFailedEmail, runSummaryEmail } from "@/lib/email/run-summary";
import type { Report } from "@/lib/results";

// Phase 7: scheduled audits (plan cadence, at most once per slot, limits) and summary emails.

afterAll(async () => { await pool.end(); });

async function setup(plan: string) {
  const w = await newWorkspace();
  await setPlan(w.org, plan, "active", days(-1), null);
  const s = await addSite(rpc, { orgId: w.org, userId: w.user, url: `https://s${Math.random().toString(36).slice(2, 8)}.example.com/`, checkReachable: false, resolve: async () => ["93.184.216.34"] });
  if (!s.ok) throw new Error(s.message);
  return { ...w, siteId: s.siteId };
}
const save = (w: { org: string; user: string; siteId: string }, cadence: "weekly" | "monthly" | "off", notify = true) =>
  saveSchedule(rpc, { orgId: w.org, userId: w.user, siteId: w.siteId, cadence, skills: ["seo-audit", "geo-audit"], notify });
const makeDue = (siteId: string) => pool.query("update schedules set next_run_at = now() - interval '1 minute' where site_id = $1", [siteId]);
const enqueue = vi.fn(async () => true);

describe("saving a schedule", () => {
  it("follows the plan: none on trial, monthly on starter, weekly on growth", async () => {
    const trial = await newWorkspace();
    const s = await addSite(rpc, { orgId: trial.org, userId: trial.user, url: "https://trial-site.example.com/", checkReachable: false, resolve: async () => ["93.184.216.34"] });
    if (!s.ok) throw new Error(s.message);
    expect(await save({ ...trial, siteId: s.siteId }, "monthly")).toEqual({ ok: false, reason: "schedule_not_in_plan" });

    const starter = await setup("starter");
    expect(await save(starter, "weekly")).toEqual({ ok: false, reason: "cadence_not_in_plan" });
    const ok = await save(starter, "monthly");
    expect(ok.ok).toBe(true);
    const next = new Date((ok as { nextRunAt: string }).nextRunAt);
    expect(next.getUTCHours()).toBe(3);
    expect(next.getTime() - Date.now()).toBeGreaterThan(27 * 864e5);

    const growth = await setup("growth");
    const wk = await save(growth, "weekly");
    expect(wk.ok).toBe(true);
    expect(new Date((wk as { nextRunAt: string }).nextRunAt).getTime() - Date.now()).toBeLessThan(8 * 864e5);
  });

  it("keeps the slot when only the audits or email choice change, and can be turned off", async () => {
    const w = await setup("growth");
    const a = await save(w, "weekly");
    const b = await save(w, "weekly", false);
    expect(b).toEqual(a);
    const { rows } = await pool.query("select notify_user_ids from schedules where site_id = $1", [w.siteId]);
    expect(rows[0].notify_user_ids).toEqual([]);
    expect(await save(w, "off")).toEqual({ ok: true, nextRunAt: null });
    expect((await pool.query("select 1 from schedules where site_id = $1", [w.siteId])).rowCount).toBe(0);
  });

  it("refuses a site from another workspace", async () => {
    const a = await setup("growth");
    const b = await setup("growth");
    expect(await saveSchedule(rpc, { orgId: a.org, userId: a.user, siteId: b.siteId, cadence: "weekly", skills: ["seo-audit"], notify: true }))
      .toEqual({ ok: false, reason: "unknown_site" });
  });
});

describe("the schedule tick", () => {
  it("starts a due run once per slot, as a scheduled run with the chosen audits", async () => {
    const w = await setup("growth");
    await save(w, "weekly");
    await makeDue(w.siteId);
    enqueue.mockClear();
    const now = new Date();
    const [first, second] = await Promise.all([runDueSchedules(rpc, { enqueue, now }), runDueSchedules(rpc, { enqueue, now })]);
    const started = [...first.started, ...second.started].filter((x) => x.siteId === w.siteId);
    expect(started).toHaveLength(1);
    expect(enqueue).toHaveBeenCalledWith(rpc, started[0].runId);
    const { rows: [run] } = await pool.query("select trigger, skills from audit_runs where id = $1", [started[0].runId]);
    expect(run).toEqual({ trigger: "schedule", skills: ["seo-audit", "geo-audit"] });
    const { rows: [s] } = await pool.query("select last_run_id, next_run_at from schedules where site_id = $1", [w.siteId]);
    expect(s.last_run_id).toBe(started[0].runId);
    expect(new Date(s.next_run_at).getTime()).toBeGreaterThan(Date.now() + 6 * 864e5);
  });

  it("skips a slot when the month's audits are used, without starting a run", async () => {
    const w = await setup("starter");
    await save(w, "monthly");
    await makeDue(w.siteId);
    // Use up the month: 8 of 8 audits on starter.
    const ent = (await pool.query("select window_start, window_end from org_entitlement($1)", [w.org])).rows[0];
    await pool.query(
      `insert into usage_periods(org_id, period_start, period_end, runs_used) values ($1, $2, $3, 8)
       on conflict (org_id, period_start) do update set runs_used = 8`, [w.org, ent.window_start, ent.window_end]);
    const res = await runDueSchedules(rpc, { enqueue });
    expect(res.skipped).toContainEqual({ siteId: w.siteId, reason: "limit_reached" });
    const { rows: [s] } = await pool.query("select last_skip_reason, enabled from schedules where site_id = $1", [w.siteId]);
    expect(s).toEqual({ last_skip_reason: "limit_reached", enabled: true });
    expect(skipReasonText("limit_reached")).toMatch(/used up/);
    expect((await pool.query("select count(*)::int n from audit_runs where site_id = $1", [w.siteId])).rows[0].n).toBe(0);
  });

  it("pauses a weekly schedule after a move to a monthly-only plan", async () => {
    const w = await setup("growth");
    await save(w, "weekly");
    await setPlan(w.org, "starter", "active", days(-1), null);
    await makeDue(w.siteId);
    await runDueSchedules(rpc, { enqueue });
    const { rows: [s] } = await pool.query("select enabled, last_skip_reason from schedules where site_id = $1", [w.siteId]);
    expect(s).toEqual({ enabled: false, last_skip_reason: "cadence_not_in_plan" });
  });

  it("runs as the owner when the person who set it up has left", async () => {
    const w = await setup("growth");
    const other = await newUser();
    await pool.query("insert into memberships(org_id, user_id, role) values ($1, $2, 'member')", [w.org, other]);
    await saveSchedule(rpc, { orgId: w.org, userId: other, siteId: w.siteId, cadence: "weekly", skills: ["seo-audit"], notify: true });
    await pool.query("delete from memberships where org_id = $1 and user_id = $2", [w.org, other]);
    await makeDue(w.siteId);
    const res = await runDueSchedules(rpc, { enqueue });
    const mine = res.started.find((x) => x.siteId === w.siteId)!;
    const { rows: [run] } = await pool.query("select requested_by from audit_runs where id = $1", [mine.runId]);
    expect(run.requested_by).toBe(w.user);
  });
});

const report = (skill: Report["audit"]["skill"], score: number, title = "Pages missing a title"): Report => ({
  audit: { skill, run_id: "run-002", crawl: { pages_fetched: 10 } },
  score: { overall: score, categories: [] },
  summary: { headline: "h", counts: { critical: 1, high: 0, medium: 0, low: 0, info: 0, pass: 0, not_assessed: 0 } },
  findings: [{ id: "SEO-001", category: "crawl", title, status: "fail", severity: "critical", confidence: "high", affected_urls: [], affected_count: 10 }],
  comparison: { previous_run_id: "run-001", previous_score: score - 10, score_change: 10, fixed: [], still_open: ["SEO-001"], regressed: [], new: [], not_comparable: [] },
});
const ctx = { appName: "SiteAudit", appUrl: "https://app.example.com", siteLabel: "Acme <Shop>", siteUrl: "https://acme.example.com/", siteId: "s1", runId: "r1", runLabel: "run-002", cadence: "weekly" as const };

describe("summary email", () => {
  it("shows the score, the change and a link, and escapes text from the site", () => {
    const m = runSummaryEmail([report("seo-audit", 72, "<script>x</script>")], [report("seo-audit", 62)], ctx);
    expect(m.subject).toBe("Acme <Shop>: score 72 (+10), 0 fixed, 0 new");
    expect(m.html).toContain("Acme &lt;Shop&gt;");
    expect(m.html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("https://app.example.com/runs/r1");
    expect(m.html).toContain("[PLACEHOLDER: legal text to be supplied by counsel]");
    expect(m.text).toContain("Readiness score: 72/100");
    expect(m.text).toContain("See full results: https://app.example.com/runs/r1");
  });

  it("says plainly when a scheduled audit didn't finish", () => {
    const m = runFailedEmail("site_unreachable", ctx);
    expect(m.subject).toBe("Acme <Shop>: this week's audit didn't finish");
    expect(m.text).toMatch(/didn.t use an audit/);
  });

  it("posts to Resend with the key in the header only", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify({ id: "em_1" }), { status: 200 }); }) as unknown as typeof fetch;
    const r = await resendMailer({ apiKey: "re_test", from: "Audits <audits@example.com>", fetchImpl: fake }).send({ to: ["a@example.com"], subject: "s", html: "h", text: "t", idempotencyKey: "k1" });
    expect(r).toEqual({ ok: true, id: "em_1" });
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    const h = calls[0].init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer re_test");
    expect(h["Idempotency-Key"]).toBe("k1");
    expect(String(calls[0].init.body)).not.toContain("re_test");
  });
});

describe("sending the summary", () => {
  async function finishedScheduledRun() {
    const w = await setup("growth");
    await save(w, "weekly");
    await makeDue(w.siteId);
    const { started } = await runDueSchedules(rpc, { enqueue });
    const runId = started.find((x) => x.siteId === w.siteId)!.runId;
    await pool.query("update audit_runs set status = 'done', finished_at = now() where id = $1", [runId]);
    await pool.query("update auth.users set email = 'owner@example.com' where id = $1", [w.user]);
    return { ...w, runId };
  }
  const deps = (sent: Email[], ok = true): NotifyDeps => ({
    mailer: { send: async (e) => { sent.push(e); return ok ? { ok: true, id: "x" } : { ok: false, error: "down" }; } },
    loadRun: async (id) => ({ run_id: id, site_id: "s", site_label: "Acme", site_url: "https://acme.example.com/", run_label: "run-001", status: "done", error_code: null, cadence: "weekly", baseline_run_id: null }),
    loadReports: async () => [report("seo-audit", 70)],
  });

  it("emails opted-in members once, and never for a manual run", async () => {
    const { runId } = await finishedScheduledRun();
    const sent: Email[] = [];
    expect(await notifyRunFinished(rpc, runId, deps(sent))).toBe("sent");
    expect(sent[0].to).toEqual(["owner@example.com"]);
    expect(await notifyRunFinished(rpc, runId, deps(sent))).toBe("skipped");
    expect(sent).toHaveLength(1);

    await pool.query("update audit_runs set trigger = 'manual', notified_at = null where id = $1", [runId]);
    expect(await notifyRunFinished(rpc, runId, deps(sent))).toBe("skipped");
  });

  it("releases the claim when sending fails, so a retry can send it", async () => {
    const { runId } = await finishedScheduledRun();
    const sent: Email[] = [];
    expect(await notifyRunFinished(rpc, runId, deps(sent, false))).toBe("failed");
    expect(await notifyRunFinished(rpc, runId, deps(sent, true))).toBe("sent");
  });

  it("skips people who turned the email off or left the workspace", async () => {
    const w = await finishedScheduledRun();
    await save(w, "weekly", false);
    expect(await notifyRunFinished(rpc, w.runId, deps([]))).toBe("no_recipients");
  });
});

describe("schedule functions are server-only", () => {
  it("are not callable by signed-in users", async () => {
    const { rows } = await pool.query(`
      select p.proname, has_function_privilege('authenticated', p.oid, 'execute') as auth_exec
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'audit' and p.proname in ('set_schedule','clear_schedule','claim_due_schedules','record_schedule_attempt','claim_run_notification','release_run_notification','run_notification_recipients')`);
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.auth_exec === false)).toBe(true);
  });
});
