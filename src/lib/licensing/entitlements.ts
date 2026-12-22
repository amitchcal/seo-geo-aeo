import type { Rpc } from "@/lib/db/rpc";

// Thin, typed wrappers over the SQL entitlement functions (see
// supabase/migrations/0001_licensing.sql). All decisions happen in SQL.

export type Mode = "full" | "read_only" | "none";

export interface Entitlement {
  mode: Mode;
  reason: string;
  plan_code: string | null;
  status: string | null;
  source: "trial" | "license_key" | "parent" | "admin" | null;
  window_start: string | null;
  window_end: string | null;
  sites: number;
  runs_per_month: number;
  pages_per_run: number;
  schedule_cadence: "none" | "monthly" | "weekly";
  seats: number;
  concurrent_runs: number;
  exports: boolean;
}

export interface Reservation {
  ok: boolean;
  reason: string;
  reservation_id: string | null;
  runs_used: number;
  runs_limit: number;
  resets_at: string | null;
}

export async function getEntitlement(db: Rpc, orgId: string): Promise<Entitlement> {
  const [row] = await db.call<Entitlement>("org_entitlement", { p_org: orgId });
  return row;
}

export async function reserveRun(db: Rpc, orgId: string, userId: string): Promise<Reservation> {
  const [row] = await db.call<Reservation>("reserve_run", { p_org: orgId, p_user: userId });
  return row;
}

/** consumed: results saved. released: the run failed before results were saved (credit returned). */
export async function settleRun(db: Rpc, reservationId: string, outcome: "consumed" | "released") {
  const [row] = await db.call<{ settle_run: boolean }>("settle_run", {
    p_reservation: reservationId,
    p_outcome: outcome,
  });
  return Boolean(row?.settle_run ?? row);
}

export async function canAddMember(db: Rpc, orgId: string) {
  const [row] = await db.call<{ can_add_member: boolean }>("can_add_member", { p_org: orgId });
  return Boolean(row?.can_add_member ?? row);
}

export async function allowRequest(db: Rpc, key: string, limit: number, windowSeconds: number) {
  const [row] = await db.call<{ hit_rate_limit: boolean }>("hit_rate_limit", {
    p_key: key,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  return Boolean(row?.hit_rate_limit ?? row);
}
