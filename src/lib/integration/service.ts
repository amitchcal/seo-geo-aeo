import { z } from "zod";
import type { Rpc } from "@/lib/db/rpc";
import type { Entitlement } from "@/lib/licensing/entitlements";

// Integration API logic for the parent product (website-building suite).
// The parent owns billing and customers; this module keeps workspaces and
// enforces the plan the parent assigns. Workspaces are keyed by the parent's
// customer id (external_ref).

export const PlanInput = z.object({
  plan_code: z.string().min(1).max(40),
  status: z.enum(["active", "suspended", "expired"]).default("active"),
  period_end: z.string().datetime().nullable().optional(),
});

export const WorkspaceInput = z.object({
  external_ref: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["business", "agency"]).default("business"),
  country: z.string().regex(/^[A-Za-z]{2}$/).default("IN"),
  owner_email: z.string().email(),
  plan: PlanInput.optional(),
});

export type FindOrCreateUser = (email: string) => Promise<string>;

export type ServiceResult<T> = { ok: true; status: 200 | 201; data: T } | { ok: false; status: 400 | 404; error: string };

async function orgByRef(db: Rpc, ref: string): Promise<string | null> {
  const [row] = await db.call<{ org_id: string | null }>("org_by_external_ref", { p_external_ref: ref });
  return row?.org_id ?? null;
}

async function describe(db: Rpc, orgId: string, ref: string) {
  const [e] = await db.call<Entitlement>("org_entitlement", { p_org: orgId });
  const [u] = await db.call<{ runs_used: number }>("org_usage", { p_org: orgId });
  return { workspace_id: orgId, external_ref: ref, entitlement: e, runs_used_this_month: u?.runs_used ?? 0 };
}

/** Create the workspace if this external_ref is new (idempotent), then apply the plan if given. */
export async function upsertWorkspace(db: Rpc, findOrCreateUser: FindOrCreateUser, body: unknown) {
  const parsed = WorkspaceInput.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } as const;
  const input = parsed.data;
  let orgId = await orgByRef(db, input.external_ref);
  let created = false;
  if (!orgId) {
    const userId = await findOrCreateUser(input.owner_email.toLowerCase());
    const [row] = await db.call<{ org_id: string }>("create_workspace", {
      p_user: userId, p_name: input.name, p_kind: input.kind, p_country: input.country.toUpperCase(),
      p_external_ref: input.external_ref, p_trial: false,
    });
    orgId = row.org_id;
    created = true;
  }
  if (input.plan) {
    const r = await setPlan(db, input.external_ref, input.plan);
    if (!r.ok) return r;
  }
  return { ok: true, status: created ? 201 : 200, data: await describe(db, orgId, input.external_ref) } as const;
}

export async function setPlan(db: Rpc, ref: string, body: unknown) {
  const parsed = PlanInput.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } as const;
  const orgId = await orgByRef(db, ref);
  if (!orgId) return { ok: false, status: 404, error: "No workspace with that external_ref" } as const;
  const [r] = await db.call<{ ok: boolean; reason: string }>("assign_plan", {
    p_org: orgId, p_plan_code: parsed.data.plan_code, p_source: "parent", p_status: parsed.data.status,
    p_period_end: parsed.data.period_end ?? null, p_external_ref: ref, p_actor: "integration-api",
  });
  if (!r.ok) return { ok: false, status: 400, error: r.reason } as const;
  return { ok: true, status: 200, data: await describe(db, orgId, ref) } as const;
}

export async function getWorkspace(db: Rpc, ref: string) {
  const orgId = await orgByRef(db, ref);
  if (!orgId) return { ok: false, status: 404, error: "No workspace with that external_ref" } as const;
  return { ok: true, status: 200, data: await describe(db, orgId, ref) } as const;
}
