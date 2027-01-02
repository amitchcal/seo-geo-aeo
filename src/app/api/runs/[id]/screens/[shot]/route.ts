import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";
import { currentWorkspace } from "@/lib/workspace";

// GET /api/runs/:id/screens/1-phone : one saved screenshot.
// Row-level security limits the read to the signed-in user's own workspaces.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; shot: string }> }) {
  const ws = await currentWorkspace();
  const { id, shot } = await params;
  const m = shot.match(/^(\d)-(desktop|phone)$/);
  if (!ws || !m) return new NextResponse("Not found", { status: 404 });
  const supabase = await supabaseServer();
  const { data } = await supabase.from("run_screens").select("image")
    .eq("run_id", id).eq("org_id", ws.id).eq("position", Number(m[1])).eq("device", m[2]).maybeSingle();
  // The data API returns bytea as "\x" followed by hex.
  if (typeof data?.image !== "string" || !data.image.startsWith("\\x")) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(Buffer.from(data.image.slice(2), "hex")), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" },
  });
}
