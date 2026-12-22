import { NextResponse, type NextRequest } from "next/server";
import { currentUser } from "@/lib/supabase/server";
import { currentWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { redeemLicense, REDEEM_MESSAGES } from "@/lib/licensing/redeem";

// A-07: JSON version of the plan page's "Apply key" form.
export async function POST(req: NextRequest) {
  const user = await currentUser();
  const ws = await currentWorkspace();
  if (!user || !ws) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (ws.role === "member") return NextResponse.json({ error: "Only workspace owners and admins can apply keys." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const result = await redeemLicense(adminRpc(), { orgId: ws.id, userId: user.id, key: String(body.key ?? "") });
  if (result.ok) return NextResponse.json(result);
  return NextResponse.json({ error: REDEEM_MESSAGES[result.reason] }, { status: result.reason === "rate_limited" ? 429 : 400 });
}
