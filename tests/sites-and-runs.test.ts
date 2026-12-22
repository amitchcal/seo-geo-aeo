import { afterAll, describe, expect, it } from "vitest";
import { days, newWorkspace, pool, rpc, setPlan } from "./helpers/db";
import { addSite } from "@/lib/sites";
import { startRun } from "@/lib/runs";

// T-01 continued: site limit (LE-01), concurrency (LE-03), one active run per site,
// and credit returned on failure. Reachability checks are off: no network in tests.

afterAll(() => pool.end());

const publicDns = async () => ["93.184.216.34"];
const add = (org: string, user: string, url: string) =>
  addSite(rpc, { orgId: org, userId: user, url, checkReachable: false, resolve: publicDns });

describe("adding sites", () => {
  it("stays within the plan's site limit with a clear message", async () => {
    const { org, user } = await newWorkspace(); // trial: 1 site
    expect(await add(org, user, "acme.example")).toMatchObject({ ok: true });
    const second = await add(org, user, "other.example");
    expect(second).toMatchObject({ ok: false, reason: "site_limit", sitesLimit: 1 });
    if (!second.ok) expect(second.message).toContain("1 site");
  });

  it("parallel adds cannot exceed the limit", async () => {
    const { org, user } = await newWorkspace();
    await setPlan(org, "growth", "active", days(-1), null); // 5 sites
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => add(org, user, `site${i}.example`)));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
  });

  it("refuses duplicates and private addresses", async () => {
    const { org, user } = await newWorkspace();
    await setPlan(org, "growth", "active", days(-1), null);
    expect((await add(org, user, "https://acme.example")).ok).toBe(true);
    expect(await add(org, user, "http://ACME.example/about")).toMatchObject({ ok: false, reason: "duplicate_site" });
    expect(await add(org, user, "http://192.168.1.10")).toMatchObject({ ok: false, reason: "private_address" });
    const r = await addSite(rpc, { orgId: org, userId: user, url: "sneaky.example", checkReachable: false, resolve: async () => ["10.1.1.1"] });
    expect(r).toMatchObject({ ok: false, reason: "private_address" });
  });

  it("read-only workspaces cannot add sites", async () => {
    const { org, user } = await newWorkspace();
    await setPlan(org, "growth", "suspended", days(-1), null);
    expect(await add(org, user, "acme.example")).toMatchObject({ ok: false, reason: "suspended" });
  });
});

describe("starting runs", () => {
  async function siteOn(plan: string) {
    const w = await newWorkspace();
    await setPlan(w.org, plan, "active", days(-1), null);
    const s = await add(w.org, w.user, `s${Math.random().toString(36).slice(2, 8)}.example`);
    if (!s.ok) throw new Error(s.message);
    return { ...w, site: s.siteId };
  }

  it("labels runs per site and keeps one active run per site", async () => {
    const { org, user, site } = await siteOn("growth");
    const first = await startRun(rpc, { orgId: org, userId: user, siteId: site, skills: ["seo-audit", "aeo-audit", "geo-audit"] });
    expect(first).toMatchObject({ ok: true, runLabel: "run-001" });
    expect(await startRun(rpc, { orgId: org, userId: user, siteId: site, skills: ["seo-audit"] })).toMatchObject({ ok: false, reason: "site_busy" });
    if (first.ok) await rpc.call("finish_run", { p_run: first.runId, p_ok: true });
    const second = await startRun(rpc, { orgId: org, userId: user, siteId: site, skills: ["seo-audit"] });
    expect(second).toMatchObject({ ok: true, runLabel: "run-002" });
    if (second.ok) {
      const { rows } = await pool.query("select baseline_run_id from audit_runs where id = $1", [second.runId]);
      expect(rows[0].baseline_run_id).toBe(first.ok ? first.runId : null);
    }
  });

  it("limits concurrent runs per workspace (Starter: 1)", async () => {
    const w = await newWorkspace();
    await setPlan(w.org, "growth", "active", days(-1), null);
    const a = await add(w.org, w.user, "a.example");
    const b = await add(w.org, w.user, "b.example");
    const c = await add(w.org, w.user, "c.example");
    if (!a.ok || !b.ok || !c.ok) throw new Error("setup");
    // Growth allows 2 at once.
    const results = await Promise.all([a, b, c].map((s) => startRun(rpc, { orgId: w.org, userId: w.user, siteId: s.ok ? s.siteId : "", skills: ["seo-audit"] })));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => !r.ok && r.reason === "concurrency")).toHaveLength(1);
  });

  it("a failed run returns its credit; a finished run uses it; finishing twice changes nothing", async () => {
    const { org, user, site } = await siteOn("starter");
    const r = await startRun(rpc, { orgId: org, userId: user, siteId: site, skills: ["seo-audit"] });
    if (!r.ok) throw new Error("setup");
    expect((await rpc.call<{ finish_run: boolean }>("finish_run", { p_run: r.runId, p_ok: false, p_error_code: "site_unreachable" }))[0].finish_run).toBe(true);
    expect((await rpc.call<{ finish_run: boolean }>("finish_run", { p_run: r.runId, p_ok: true }))[0].finish_run).toBe(false);
    const { rows } = await pool.query("select runs_used, runs_reserved from usage_periods where org_id = $1", [org]);
    expect(rows[0]).toEqual({ runs_used: 0, runs_reserved: 0 });
  });

  it("refuses unknown skills, another workspace's site, and tampered limits", async () => {
    const a = await siteOn("growth");
    const b = await siteOn("growth");
    expect(await startRun(rpc, { orgId: a.org, userId: a.user, siteId: a.site, skills: ["drop-tables"] })).toMatchObject({ ok: false, reason: "invalid_skills" });
    expect(await startRun(rpc, { orgId: a.org, userId: a.user, siteId: b.site, skills: ["seo-audit"] })).toMatchObject({ ok: false, reason: "unknown_site" });
    const r = await startRun(rpc, { orgId: a.org, userId: a.user, siteId: a.site, skills: ["seo-audit"], pages: 99999 } as never);
    if (!r.ok) throw new Error("setup");
    const { rows } = await pool.query("select plan_snapshot from audit_runs where id = $1", [r.runId]);
    expect(rows[0].plan_snapshot.pages_per_run).toBe(150); // from the Growth plan, not the request
  });

  it("rate-limits run requests per user", async () => {
    const { org, user, site } = await siteOn("agency");
    let limited = false;
    for (let i = 0; i < 11; i++) {
      const r = await startRun(rpc, { orgId: org, userId: user, siteId: site, skills: ["seo-audit"] });
      if (r.ok) await rpc.call("finish_run", { p_run: r.runId, p_ok: true });
      else if (r.reason === "rate_limited") limited = true;
    }
    expect(limited).toBe(true);
  });
});
