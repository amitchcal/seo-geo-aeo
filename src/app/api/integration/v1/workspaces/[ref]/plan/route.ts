import type { NextRequest } from "next/server";
import { db, reply, unauthorized } from "@/lib/integration/route-helpers";
import { setPlan } from "@/lib/integration/service";

// PUT: set plan and status (active, suspended, expired) for a parent-product customer.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ ref: string }> }) {
  const denied = unauthorized(req);
  if (denied) return denied;
  return reply(await setPlan(db(), decodeURIComponent((await params).ref), await req.json().catch(() => null)));
}
