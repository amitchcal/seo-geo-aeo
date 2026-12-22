import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { adminRpc } from "@/lib/supabase/admin";
import { runDueSchedules } from "@/lib/schedules";
import { enqueueRun } from "@/lib/queue";

// Alternative to the Trigger.dev schedule-tick task, for hosts with their own cron
// (or local testing). Needs CRON_SECRET; without it the route is switched off.
export const dynamic = "force-dynamic";

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "Not allowed" }, { status: 401 });
  const res = await runDueSchedules(adminRpc(), { enqueue: enqueueRun });
  return NextResponse.json({ started: res.started.length, skipped: res.skipped.length });
}
export const GET = POST; // Vercel Cron sends GET with the same Authorization header
