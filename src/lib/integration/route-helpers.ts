import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { checkIntegrationKey } from "./auth";
import { adminRpc, supabaseAdmin } from "@/lib/supabase/admin";

export function unauthorized(req: NextRequest) {
  return checkIntegrationKey(req.headers.get("authorization"))
    ? null
    : NextResponse.json({ error: "Invalid or missing API key" }, { status: 401 });
}

export function reply(r: { ok: boolean; status: number; data?: unknown; error?: string }) {
  return NextResponse.json(r.ok ? r.data : { error: r.error }, { status: r.status });
}

export const db = adminRpc;

/** Finds a Supabase Auth user by email, or invites one (they sign in with an email link). */
export async function findOrCreateUser(email: string): Promise<string> {
  const admin = supabaseAdmin();
  const { data: found } = await admin.rpc("user_id_by_email", { p_email: email });
  if (found) return found as string;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (error || !data.user) throw new Error(`Could not create user: ${error?.message}`);
  return data.user.id;
}
