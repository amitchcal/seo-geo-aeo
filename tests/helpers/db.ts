import { Pool } from "pg";
import type { Rpc } from "@/lib/db/rpc";

export const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 20, options: "-c search_path=audit,public" });

/** Rpc adapter over node-postgres: calls SQL functions with named arguments. */
export const rpc: Rpc = {
  async call(fn, args) {
    if (!/^[a-z_]+$/.test(fn)) throw new Error("bad function name");
    const names = Object.keys(args);
    const params = names.map((n) => {
      const v = args[n];
      // Objects and arrays of objects are jsonb; arrays of scalars are Postgres arrays (text[]).
      const isJson = v !== null && typeof v === "object" && (!Array.isArray(v) || v.some((x) => x !== null && typeof x === "object"));
      return isJson ? JSON.stringify(v) : v;
    });
    const sql = `select * from audit.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`;
    const { rows } = await pool.query(sql, params);
    return rows as never;
  },
};

export async function newUser() {
  const { rows } = await pool.query("insert into auth.users(email) values ('t@example.com') returning id");
  return rows[0].id as string;
}

/** A user with a workspace; the workspace starts on the 7-day trial. */
export async function newWorkspace(kind: "business" | "agency" = "business") {
  const user = await newUser();
  const [row] = await rpc.call<{ org_id: string; trial_started: boolean }>("create_workspace", {
    p_user: user,
    p_name: "Test workspace",
    p_kind: kind,
  });
  return { user, org: row.org_id, trial: row.trial_started };
}

/** Puts a workspace on a plan with a given status and period, as an admin or the parent product would. */
export async function setPlan(
  org: string,
  plan: string,
  status: "trialing" | "active" | "suspended" | "expired",
  periodStart: Date,
  periodEnd: Date | null,
  source: "trial" | "license_key" | "parent" | "admin" = "admin",
) {
  await pool.query(
    `insert into plan_assignments(org_id, plan_code, source, status, period_start, period_end)
     values ($1, $2, $6, $3, $4, $5)
     on conflict (org_id) do update set plan_code = $2, status = $3, period_start = $4, period_end = $5, source = $6`,
    [org, plan, status, periodStart, periodEnd, source],
  );
}

export const days = (n: number, from = new Date()) => new Date(from.getTime() + n * 864e5);
