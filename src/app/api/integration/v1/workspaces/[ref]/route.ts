import type { NextRequest } from "next/server";
import { db, reply, unauthorized } from "@/lib/integration/route-helpers";
import { getWorkspace } from "@/lib/integration/service";

// GET: plan, limits and this month's usage for a parent-product customer.
export async function GET(req: NextRequest, { params }: { params: Promise<{ ref: string }> }) {
  const denied = unauthorized(req);
  if (denied) return denied;
  return reply(await getWorkspace(db(), decodeURIComponent((await params).ref)));
}
