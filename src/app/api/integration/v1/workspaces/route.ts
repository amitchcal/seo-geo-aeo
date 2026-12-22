import type { NextRequest } from "next/server";
import { db, findOrCreateUser, reply, unauthorized } from "@/lib/integration/route-helpers";
import { upsertWorkspace } from "@/lib/integration/service";

// POST: create (or find) the workspace for a parent-product customer, optionally setting its plan.
export async function POST(req: NextRequest) {
  const denied = unauthorized(req);
  if (denied) return denied;
  return reply(await upsertWorkspace(db(), findOrCreateUser, await req.json().catch(() => null)));
}
