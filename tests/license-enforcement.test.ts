import { afterAll, describe, expect, it } from "vitest";
import { days, newUser, newWorkspace, pool, rpc, setPlan } from "./helpers/db";
import { canAddMember, getEntitlement, reserveRun, settleRun } from "@/lib/licensing/entitlements";
import { getWorkspace, setPlan as setPlanApi, upsertWorkspace } from "@/lib/integration/service";
import { checkIntegrationKey } from "@/lib/integration/auth";
import { generateLicenseKey, hashLicenseKey, normalizeLicenseKey } from "@/lib/licensing/license-keys";
import { redeemLicense } from "@/lib/licensing/redeem";
import { messageFor } from "@/lib/licensing/messages";

// T-01: license enforcement. Every rule is checked against the real SQL functions.

afterAll(() => pool.end());

const PEPPER = "test-pepper";

describe("trial", () => {
  it("a new workspace gets a 7-day trial with one audit", async () => {
    const { org, trial } = await newWorkspace();
    expect(trial).toBe(true);
    const e = await getEntitlement(rpc, org);
    expect(e).toMatchObject({ mode: "full", plan_code: "trial", runs_per_month: 1, sites: 1, exports: false });
  });

  it("each user gets one trial only, however many workspaces they create", async () => {
    const { user } = await newWorkspace();
    const [second] = await rpc.call<{ org_id: string; trial_started: boolean }>("create_workspace", {
      p_user: user, p_name: "Second", p_kind: "agency",
    });
    expect(second.trial_started).toBe(false);
    expect((await getEntitlement(rpc, second.org_id)).mode).toBe("none");
  });

  it("after the trial ends the workspace is read-only", async () => {
    const { org, user } = await newWorkspace();
    const [r] = await rpc.call("reserve_run", { p_org: org, p_user: user, p_now: days(8) });
    expect(r).toMatchObject({ ok: false, reason: "trial_ended" });
    const [e] = await rpc.call("org_entitlement", { p_org: org, p_now: days(8) });
    expect(e).toMatchObject({ mode: "read_only" });
  });
});

describe("run limit (LE-02)", () => {
  it("blocks the run after the monthly limit and says when it resets", async () => {
    const { org, user } = await newWorkspace();
    const first = await reserveRun(rpc, org, user);
    expect(first.ok).toBe(true);
    const second = await reserveRun(rpc, org, user);
    expect(second).toMatchObject({ ok: false, reason: "limit_reached", runs_used: 1, runs_limit: 1 });
    expect(second.resets_at).not.toBeNull();
  });

  it("10 parallel requests with 1 run left start exactly 1", async () => {
    const { org, user } = await newWorkspace();
    await setPlan(org, "starter", "active", days(-1), days(29)); // 8 runs
    for (let i = 0; i < 7; i++) expect((await reserveRun(rpc, org, user)).ok).toBe(true);
    const results = await Promise.all(Array.from({ length: 10 }, () => reserveRun(rpc, org, user)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => r.reason === "limit_reached")).toHaveLength(9);
    const { rows } = await pool.query("select runs_used + runs_reserved as n from usage_periods where org_id = $1", [org]);
    expect(rows[0].n).toBe(8);
  });

  it("a run that fails returns its credit, and settling twice changes nothing", async () => {
    const { org, user } = await newWorkspace();
    const r = await reserveRun(rpc, org, user);
    expect(await settleRun(rpc, r.reservation_id!, "released")).toBe(true);
    expect(await settleRun(rpc, r.reservation_id!, "released")).toBe(false);
    expect(await settleRun(rpc, r.reservation_id!, "consumed")).toBe(false);
    expect((await reserveRun(rpc, org, user)).ok).toBe(true);
  });

  it("a consumed run counts as used", async () => {
    const { org, user } = await newWorkspace();
    const r = await reserveRun(rpc, org, user);
    expect(await settleRun(rpc, r.reservation_id!, "consumed")).toBe(true);
    const { rows } = await pool.query("select runs_used, runs_reserved from usage_periods where org_id = $1", [org]);
    expect(rows[0]).toEqual({ runs_used: 1, runs_reserved: 0 });
  });

  it("usage resets each month on an annual plan", async () => {
    const { org, user } = await newWorkspace();
    const start = new Date("2026-01-15T00:00:00Z");
    await setPlan(org, "starter", "active", start, new Date("2027-01-15T00:00:00Z"));
    const jan = new Date("2026-01-20T00:00:00Z");
    for (let i = 0; i < 8; i++) expect((await rpc.call<{ ok: boolean }>("reserve_run", { p_org: org, p_user: user, p_now: jan }))[0].ok).toBe(true);
    expect((await rpc.call<{ ok: boolean }>("reserve_run", { p_org: org, p_user: user, p_now: jan }))[0].ok).toBe(false);
    const feb = new Date("2026-02-16T00:00:00Z");
    const [r] = await rpc.call<{ ok: boolean; runs_used: number }>("reserve_run", { p_org: org, p_user: user, p_now: feb });
    expect(r).toMatchObject({ ok: true, runs_used: 1 });
  });

  it("reserve_run takes no limits from the caller: limits come only from the plan", async () => {
    const { rows } = await pool.query(
      "select pg_get_function_identity_arguments('audit.reserve_run'::regproc) as args",
    );
    expect(rows[0].args).toBe("p_org uuid, p_user uuid, p_now timestamp with time zone");
  });
});

describe("plan states (LE-08)", () => {
  it("expired and suspended plans cannot start runs, and old reports stay readable", async () => {
    const a = await newWorkspace();
    await setPlan(a.org, "growth", "expired", days(-60), null);
    expect(await reserveRun(rpc, a.org, a.user)).toMatchObject({ ok: false, reason: "expired" });
    expect((await getEntitlement(rpc, a.org)).mode).toBe("read_only");

    const b = await newWorkspace();
    await setPlan(b.org, "growth", "suspended", days(-10), null);
    expect(await reserveRun(rpc, b.org, b.user)).toMatchObject({ ok: false, reason: "suspended" });
  });

  it("a plan with an end date stops at that date", async () => {
    const { org, user } = await newWorkspace();
    await setPlan(org, "growth", "active", days(-10), days(5));
    expect((await reserveRun(rpc, org, user)).ok).toBe(true);
    const [later] = await rpc.call("reserve_run", { p_org: org, p_user: user, p_now: days(6) });
    expect(later).toMatchObject({ ok: false, reason: "expired" });
  });

  it("an open-ended plan keeps working", async () => {
    const { org, user } = await newWorkspace();
    await setPlan(org, "growth", "active", days(-400), null);
    expect((await reserveRun(rpc, org, user)).ok).toBe(true);
  });

  it("exports need a non-trial plan", async () => {
    const { org } = await newWorkspace();
    expect((await getEntitlement(rpc, org)).exports).toBe(false);
    await setPlan(org, "starter", "active", days(-1), null);
    expect((await getEntitlement(rpc, org)).exports).toBe(true);
  });
});

describe("seats (LE-07)", () => {
  it("allows members only up to the plan's seats", async () => {
    const { org } = await newWorkspace();
    await setPlan(org, "growth", "active", days(-1), days(29)); // 3 seats
    expect(await canAddMember(rpc, org)).toBe(true);
    for (let i = 0; i < 2; i++) {
      const u = await newUser();
      await pool.query("insert into memberships(org_id, user_id, role) values ($1, $2, 'member')", [org, u]);
    }
    expect(await canAddMember(rpc, org)).toBe(false);
  });
});

describe("integration API (parent product sets the plan)", () => {
  const ownerFor = async () => newUser();

  it("rejects missing, wrong and short API keys", () => {
    const key = "k".repeat(40);
    expect(checkIntegrationKey(null, key)).toBe(false);
    expect(checkIntegrationKey("Bearer wrong", key)).toBe(false);
    expect(checkIntegrationKey(`Bearer ${key}`, key)).toBe(true);
    expect(checkIntegrationKey(`Bearer ${key}`, `old${"x".repeat(40)}, ${key}`)).toBe(true); // rotation
    expect(checkIntegrationKey("Bearer short", "short")).toBe(false);
  });

  it("provisions a workspace once per external_ref, with no trial, and applies the plan", async () => {
    const ref = `cust_${Math.random().toString(36).slice(2)}`;
    const body = { external_ref: ref, name: "Client Co", owner_email: "owner@client.test", plan: { plan_code: "growth" } };
    const first = await upsertWorkspace(rpc, ownerFor, body);
    expect(first).toMatchObject({ ok: true, status: 201 });
    const second = await upsertWorkspace(rpc, ownerFor, body);
    expect(second).toMatchObject({ ok: true, status: 200 });
    if (first.ok && second.ok) {
      expect(second.data.workspace_id).toBe(first.data.workspace_id);
      expect(first.data.entitlement).toMatchObject({ mode: "full", plan_code: "growth", source: "parent", runs_per_month: 40 });
    }
  });

  it("suspends and resumes a workspace", async () => {
    const ref = `cust_${Math.random().toString(36).slice(2)}`;
    const created = await upsertWorkspace(rpc, ownerFor, { external_ref: ref, name: "C", owner_email: "o@c.test", plan: { plan_code: "starter" } });
    if (!created.ok) throw new Error("setup failed");
    const org = created.data.workspace_id;
    const user = (await pool.query("select user_id from memberships where org_id = $1", [org])).rows[0].user_id;
    await setPlanApi(rpc, ref, { plan_code: "starter", status: "suspended" });
    expect(await reserveRun(rpc, org, user)).toMatchObject({ ok: false, reason: "suspended" });
    await setPlanApi(rpc, ref, { plan_code: "starter", status: "active" });
    expect((await reserveRun(rpc, org, user)).ok).toBe(true);
  });

  it("changing plan mid-month keeps the audits already used", async () => {
    const ref = `cust_${Math.random().toString(36).slice(2)}`;
    const created = await upsertWorkspace(rpc, ownerFor, { external_ref: ref, name: "C", owner_email: "o@c.test", plan: { plan_code: "starter" } });
    if (!created.ok) throw new Error("setup failed");
    const org = created.data.workspace_id;
    const user = (await pool.query("select user_id from memberships where org_id = $1", [org])).rows[0].user_id;
    for (let i = 0; i < 3; i++) await reserveRun(rpc, org, user);
    const after = await setPlanApi(rpc, ref, { plan_code: "growth" });
    expect(after).toMatchObject({ ok: true });
    if (after.ok) expect(after.data.runs_used_this_month).toBe(3);
  });

  it("refuses unknown plans, the trial plan, bad input and unknown workspaces", async () => {
    const ref = `cust_${Math.random().toString(36).slice(2)}`;
    await upsertWorkspace(rpc, ownerFor, { external_ref: ref, name: "C", owner_email: "o@c.test" });
    expect(await setPlanApi(rpc, ref, { plan_code: "platinum" })).toMatchObject({ ok: false, status: 400, error: "unknown_plan" });
    expect(await setPlanApi(rpc, ref, { plan_code: "trial" })).toMatchObject({ ok: false, error: "unknown_plan" });
    expect(await setPlanApi(rpc, ref, { plan_code: "growth", status: "free-forever" })).toMatchObject({ ok: false, status: 400 });
    expect(await getWorkspace(rpc, "nope")).toMatchObject({ ok: false, status: 404 });
    expect(await upsertWorkspace(rpc, ownerFor, { name: "No ref" })).toMatchObject({ ok: false, status: 400 });
  });

  it("a license key cannot override a plan the parent manages", async () => {
    const ref = `cust_${Math.random().toString(36).slice(2)}`;
    const created = await upsertWorkspace(rpc, ownerFor, { external_ref: ref, name: "C", owner_email: "o@c.test", plan: { plan_code: "starter" } });
    if (!created.ok) throw new Error("setup failed");
    const key = generateLicenseKey();
    await pool.query("insert into license_keys(key_hash, plan_code, duration_days) values ($1, 'agency', 30)", [hashLicenseKey(key, PEPPER)]);
    const user = await newUser();
    expect(await redeemLicense(rpc, { orgId: created.data.workspace_id, userId: user, key, pepper: PEPPER }))
      .toEqual({ ok: false, reason: "managed_by_parent" });
  });
});

describe("license keys", () => {
  async function mintKey(plan = "growth", daysValid = 365) {
    const key = generateLicenseKey();
    await pool.query("insert into license_keys(key_hash, plan_code, duration_days) values ($1, $2, $3)", [
      hashLicenseKey(key, PEPPER), plan, daysValid,
    ]);
    return key;
  }

  it("accepts keys pasted with odd spacing and case", () => {
    expect(normalizeLicenseKey(" aud 7k3m-q9xp 2htr wc5d ")).toBe("AUD-7K3M-Q9XP-2HTR-WC5D");
    expect(normalizeLicenseKey("AUD-1234")).toBeNull();
  });

  it("a key is redeemed once only", async () => {
    const key = await mintKey();
    const a = await newWorkspace();
    const b = await newWorkspace();
    expect(await redeemLicense(rpc, { orgId: a.org, userId: a.user, key, pepper: PEPPER })).toMatchObject({ ok: true, planCode: "growth" });
    expect(await redeemLicense(rpc, { orgId: b.org, userId: b.user, key, pepper: PEPPER })).toEqual({ ok: false, reason: "already_redeemed" });
    expect((await getEntitlement(rpc, a.org)).plan_code).toBe("growth");
  });

  it("two workspaces redeeming the same key at once: exactly one wins", async () => {
    const key = await mintKey();
    const ws = await Promise.all(Array.from({ length: 5 }, () => newWorkspace()));
    const results = await Promise.all(ws.map((w) => redeemLicense(rpc, { orgId: w.org, userId: w.user, key, pepper: PEPPER })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("an unknown key is refused, and guessing is rate-limited", async () => {
    const { org, user } = await newWorkspace();
    const wrong = generateLicenseKey();
    for (let i = 0; i < 10; i++) {
      expect(await redeemLicense(rpc, { orgId: org, userId: user, key: wrong, pepper: PEPPER })).toEqual({ ok: false, reason: "invalid_key" });
    }
    expect(await redeemLicense(rpc, { orgId: org, userId: user, key: wrong, pepper: PEPPER })).toEqual({ ok: false, reason: "rate_limited" });
  });

});

describe("row-level security", () => {
  it("a signed-in user sees only their own workspace and cannot call entitlement functions", async () => {
    const a = await newWorkspace();
    const b = await newWorkspace();
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("grant usage on schema public, auth to authenticated; grant select on all tables in schema public to authenticated");
      await c.query("set local role authenticated");
      await c.query("select set_config('request.jwt.claim.sub', $1, true)", [a.user]);
      const { rows } = await c.query("select id from organizations");
      expect(rows.map((r) => r.id)).toEqual([a.org]);
      expect(rows.map((r) => r.id)).not.toContain(b.org);
      await expect(c.query("select * from reserve_run($1, $2)", [a.org, a.user])).rejects.toThrow(/permission denied/);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("limit messages never dead-end", () => {
  it("every blocking reason has a next step", () => {
    for (const reason of ["limit_reached", "site_limit", "seat_limit", "concurrency", "trial_ended", "suspended",
      "expired", "rate_limited", "no_plan"]) {
      const m = messageFor(reason, { planName: "Starter", used: 8, limit: 8, resetsAt: "2027-01-14T00:00:00Z" });
      expect(m.action.href).toMatch(/^(\/|mailto:)/);
      expect(m.body.length).toBeGreaterThan(20);
    }
    expect(messageFor("limit_reached", { planName: "Starter", used: 8, limit: 8, resetsAt: "2027-01-14T00:00:00Z" }).body)
      .toContain("8 of 8 audits");
  });
});
