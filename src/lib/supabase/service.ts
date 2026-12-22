import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Rpc } from "@/lib/db/rpc";
import { RpcError } from "@/lib/db/rpc";
import { DB_SCHEMA } from "@/lib/config";

// Service-role client shared by the Next.js server and the background worker.
// Next.js code imports it through admin.ts, which adds the "server-only" guard.
let admin: SupabaseClient<any, any, any> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any -- no generated types; schema is set at runtime

export function supabaseAdmin(): SupabaseClient<any, any, any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!admin) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("Supabase service credentials are not configured");
    admin = createClient(url, key, { db: { schema: DB_SCHEMA }, auth: { persistSession: false, autoRefreshToken: false } });
  }
  return admin;
}

/** Rpc adapter over the service-role client. */
export function serviceRpc(): Rpc {
  return {
    async call(fn, args) {
      const { data, error } = await supabaseAdmin().rpc(fn, args);
      if (error) throw new RpcError(fn, error.message);
      if (data === null || data === undefined) return [];
      return (Array.isArray(data) ? data : [data]) as never;
    },
  };
}

/** Name used by Next.js server code. */
export const adminRpc = serviceRpc;
