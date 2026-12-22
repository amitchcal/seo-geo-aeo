import type { Rpc } from "@/lib/db/rpc";
import { startRun, SKILLS, type Skill } from "@/lib/runs";

// Scheduled audits: saving a schedule, and the tick that starts due runs.
// The cadence a plan allows, and every limit, is checked in SQL (0004_schedules.sql).

export type Cadence = "weekly" | "monthly";

export async function saveSchedule(
  db: Rpc,
  o: { orgId: string; userId: string; siteId: string; cadence: Cadence | "off"; skills: string[]; notify: boolean },
): Promise<{ ok: true; nextRunAt: string | null } | { ok: false; reason: string }> {
  if (o.cadence === "off") {
    await db.call("clear_schedule", { p_org: o.orgId, p_user: o.userId, p_site: o.siteId });
    return { ok: true, nextRunAt: null };
  }
  const skills = [...new Set(o.skills)].filter((s): s is Skill => (SKILLS as readonly string[]).includes(s));
  if (!skills.length) return { ok: false, reason: "invalid_skills" };
  const [row] = await db.call<{ ok: boolean; reason: string; next_run_at: string | null }>("set_schedule", {
    p_org: o.orgId, p_user: o.userId, p_site: o.siteId, p_cadence: o.cadence, p_skills: skills, p_notify: o.notify,
  });
  return row.ok ? { ok: true, nextRunAt: row.next_run_at } : { ok: false, reason: row.reason };
}

export interface TickResult { started: { siteId: string; runId: string }[]; skipped: { siteId: string; reason: string }[] }

/**
 * Starts every schedule that is due. claim_due_schedules moves each one to its next slot
 * before we start the run, so a crash or an overlapping tick never runs a slot twice.
 * A slot that can't start (limit reached, site busy) is recorded and waits for the next one.
 */
export async function runDueSchedules(
  db: Rpc,
  deps: { enqueue: (db: Rpc, runId: string) => Promise<boolean>; now?: Date; limit?: number },
): Promise<TickResult> {
  const due = await db.call<{ site_id: string; org_id: string; skills: string[]; run_as: string | null }>("claim_due_schedules", {
    p_now: (deps.now ?? new Date()).toISOString(), p_limit: deps.limit ?? 50,
  });
  const out: TickResult = { started: [], skipped: [] };
  for (const s of due) {
    if (!s.run_as) {
      await db.call("record_schedule_attempt", { p_site: s.site_id, p_run: null, p_reason: "no_owner" });
      out.skipped.push({ siteId: s.site_id, reason: "no_owner" });
      continue;
    }
    const r = await startRun(db, { orgId: s.org_id, userId: s.run_as, siteId: s.site_id, skills: s.skills, trigger: "schedule" });
    if (!r.ok) {
      await db.call("record_schedule_attempt", { p_site: s.site_id, p_run: null, p_reason: r.reason });
      out.skipped.push({ siteId: s.site_id, reason: r.reason });
      continue;
    }
    await db.call("record_schedule_attempt", { p_site: s.site_id, p_run: r.runId, p_reason: null });
    // enqueueRun closes the run and returns its credit when the queue is unreachable.
    await deps.enqueue(db, r.runId);
    out.started.push({ siteId: s.site_id, runId: r.runId });
  }
  return out;
}

/** Plain words for why a scheduled slot did not run, shown on the site page. */
export function skipReasonText(reason: string | null): string | null {
  switch (reason) {
    case null: return null;
    case "limit_reached": return "The last scheduled audit was skipped because this month's audits were used up.";
    case "site_busy": return "The last scheduled audit was skipped because another audit of this site was still running.";
    case "concurrency": return "The last scheduled audit was skipped because your plan's running-audit limit was reached.";
    case "cadence_not_in_plan": return "This schedule is paused because your current plan doesn't include this frequency. Pick another and save.";
    case "trial_ended": case "expired": case "suspended": case "plan_inactive":
      return "The last scheduled audit was skipped because the workspace plan isn't active.";
    default: return "The last scheduled audit couldn't start. It will try again at the next slot.";
  }
}
