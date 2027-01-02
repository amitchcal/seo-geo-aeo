import { NextResponse, type NextRequest } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { getEntitlement } from "@/lib/licensing/entitlements";
import { buildDownload, needsExportsFlag, parseDownload } from "@/lib/exports/download";
import type { Report } from "@/lib/results";
import { applyMarks, MARK_COLUMNS, type StoredMark } from "@/lib/marks";

// GET /api/runs/:id/download?kind=fixplan|report|pdf&scope=seo-audit|aeo-audit|geo-audit|all
// Reads go through row-level security, so a user can only download their own workspace's runs.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  const ws = await currentWorkspace();
  if (!user || !ws) return new NextResponse("Please sign in again.", { status: 401 });

  const q = parseDownload(req.nextUrl.searchParams.get("kind"), req.nextUrl.searchParams.get("scope"));
  if (!q) return new NextResponse("That download isn't available.", { status: 400 });

  const { id } = await params;
  const supabase = await supabaseServer();
  const { data: run } = await supabase
    .from("audit_runs").select("id, run_label, status, site_id, sites(label, url)")
    .eq("id", id).eq("org_id", ws.id).maybeSingle();
  if (!run || run.status !== "done") return new NextResponse("We couldn't find finished results for this audit.", { status: 404 });

  if (needsExportsFlag(q.kind)) {
    const ent = await getEntitlement(adminRpc(), ws.id);
    if (!ent.exports || ent.mode === "none") {
      return new NextResponse("Report exports aren't included in your current plan. Open Plan and usage to get more, or download the fix plan instead.", { status: 403 });
    }
  }

  const [{ data: rows }, { data: marks }] = await Promise.all([
    supabase.from("audit_results").select("report").eq("run_id", run.id),
    supabase.from("finding_marks").select(MARK_COLUMNS).eq("site_id", run.site_id),
  ]);
  const site = run.sites as unknown as { label: string; url: string };
  const file = await buildDownload(applyMarks((rows ?? []).map((r) => r.report as Report), (marks ?? []) as StoredMark[]), q.kind, q.scope, {
    siteUrl: site.url, siteLabel: site.label, runLabel: run.run_label,
  });
  if (!file) return new NextResponse("That audit wasn't part of this run.", { status: 404 });

  const body = typeof file.body === "string" ? file.body : new Uint8Array(file.body);
  return new NextResponse(body, {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": `attachment; filename="${file.filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
