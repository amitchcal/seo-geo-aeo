"use server";
import { redirect } from "next/navigation";
import { requireWorkspace } from "@/lib/workspace";
import { adminRpc } from "@/lib/supabase/admin";
import { redeemLicense } from "@/lib/licensing/redeem";

export async function redeemAction(form: FormData) {
  const { user, workspace } = await requireWorkspace();
  if (workspace.role === "member") redirect("/settings/plan");
  const result = await redeemLicense(adminRpc(), {
    orgId: workspace.id,
    userId: user.id,
    key: String(form.get("key") ?? ""),
  });
  redirect(result.ok ? "/settings/plan?redeemed=1" : `/settings/plan?error=${result.reason}`);
}
