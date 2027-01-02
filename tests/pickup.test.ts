import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { days, newWorkspace, pool, rpc, setPlan } from "./helpers/db";
import { addSite } from "@/lib/sites";
import { startRun } from "@/lib/runs";
import { pickUpWaiting } from "@/lib/pickup";
import { enqueueResearch, enqueueRun, enqueueVisitorReview } from "@/lib/queue";

// The website could not reach the queue: the job must wait and be collected, not fail.
const trigger = vi.hoisted(() => vi.fn());
vi.mock("@trigger.dev/sdk", () => ({
  tasks: { trigger },
  idempotencyKeys: { create: async (k: string, o: { scope: string }) => `${o.scope}:${k}` },
}));
beforeEach(() => trigger.mockReset());
afterAll(async () => { await pool.end(); });

describe("jobs the website could not hand over", () => {
  it("keeps the audit waiting, then the worker starts it once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await newWorkspace();
    await setPlan(w.org, "growth", "active", days(-1), null);
    const s = await addSite(rpc, { orgId: w.org, userId: w.user, url: "https://pickup.example.com/", checkReachable: false, resolve: async () => ["93.184.216.34"] });
    if (!s.ok) throw new Error(s.message);
    const run = await startRun(rpc, { orgId: w.org, userId: w.user, siteId: s.siteId, skills: ["seo-audit"] });
    if (!run.ok) throw new Error(run.reason);

    trigger.mockRejectedValueOnce(new Error("Invalid API key"));
    expect(await enqueueRun(rpc, run.runId)).toBe(true);
    expect((await pool.query("select status from audit_runs where id = $1", [run.runId])).rows[0].status).toBe("queued");

    const started: string[] = [];
    const waiting = async (kind: string, before: Date) =>
      (await pool.query(`select id from ${kind} where status = 'queued' and created_at < $1 and org_id = $2`, [before, w.org])).rows.map((r) => r.id);
    const deps = { waiting, start: async (kind: string, id: string) => { started.push(`${kind} ${id}`); } };
    expect((await pickUpWaiting(deps)).started).toBe(0); // too new: the website may still be starting it
    expect((await pickUpWaiting({ ...deps, now: new Date(Date.now() + 60_000) })).started).toBe(1);
    expect(started).toEqual([`audit ${run.runId}`]);
    await rpc.call("claim_run", { p_run: run.runId });
    expect((await pickUpWaiting({ ...deps, now: new Date(Date.now() + 60_000) })).started).toBe(0);
  });

  it("uses one global key per job, so the website and the worker cannot both start it", async () => {
    await enqueueRun(rpc, "r1");
    await enqueueResearch(rpc, "r2");
    await enqueueVisitorReview(rpc, "r3");
    expect(trigger.mock.calls).toEqual([
      ["audit-run", { runId: "r1" }, { idempotencyKey: "global:audit-run-r1" }],
      ["research-run", { researchId: "r2" }, { idempotencyKey: "global:research-run-r2" }],
      ["visitor-review", { reviewId: "r3" }, { idempotencyKey: "global:visitor-review-r3" }],
    ]);
  });

  it("carries on when one job fails to start", async () => {
    const res = await pickUpWaiting({
      waiting: async (t) => ({ audit_runs: ["a", "b"], research_reports: ["c"], visitor_reviews: ["d"] })[t] ?? [],
      start: async (_kind, id) => { if (id === "a") throw new Error("no"); },
    });
    expect(res).toEqual({ started: 3, errors: ["audit a: no"] });
  });
});
