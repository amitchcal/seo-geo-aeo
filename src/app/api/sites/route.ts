import { NextResponse, type NextRequest } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { currentWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { addSite } from "@/lib/sites";

// A-01: add a site (JSON). Same checks as the Add site screen.
export async function POST(req: NextRequest) {
  const user = await currentUser();
  const ws = await currentWorkspace();
  if (!user || !ws) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const r = await addSite(adminRpc(), { orgId: ws.id, userId: user.id, url: String(body.url ?? ""), label: body.label ? String(body.label) : undefined });
  return r.ok ? NextResponse.json({ site_id: r.siteId }, { status: 201 }) : NextResponse.json({ error: r.message, reason: r.reason }, { status: 400 });
}
