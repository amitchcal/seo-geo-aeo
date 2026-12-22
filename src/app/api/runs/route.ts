import { NextResponse, type NextRequest } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { currentWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { startRun } from "@/lib/runs";
import { enqueueRun } from "@/lib/queue";
import { messageFor } from "@/lib/licensing/messages";

// A-02: start an audit run (JSON). Only site_id and skills are read from the body.
export async function POST(req: NextRequest) {
  const user = await currentUser();
  const ws = await currentWorkspace();
  if (!user || !ws) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const r = await startRun(adminRpc(), {
    orgId: ws.id, userId: user.id, siteId: String(body.site_id ?? ""),
    skills: Array.isArray(body.skills) ? body.skills.map(String) : [],
  });
  if (r.ok) {
    if (!(await enqueueRun(adminRpc(), r.runId))) {
      return NextResponse.json({ error: "We couldn't start the audit just now.", detail: "Please try again in a minute. This didn't use an audit from your plan.", reason: "enqueue_failed" }, { status: 503 });
    }
    return NextResponse.json({ run_id: r.runId, run_label: r.runLabel }, { status: 201 });
  }
  const m = messageFor(r.reason, { used: r.runsUsed, limit: r.runsLimit, resetsAt: r.resetsAt });
  const status = r.reason === "rate_limited" ? 429 : ["limit_reached", "concurrency", "site_busy"].includes(r.reason) ? 409 : 400;
  return NextResponse.json({ error: m.title, detail: m.body, reason: r.reason, next: m.action }, { status });
}
