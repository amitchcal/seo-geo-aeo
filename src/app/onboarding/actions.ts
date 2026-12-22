"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { z } from "zod";
import { currentUser } from "@/lib/supabase/server";
import { adminRpc } from "@/lib/supabase/admin";

const Input = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["business", "agency"]),
  country: z.string().regex(/^[A-Z]{2}$/),
});

export async function createWorkspaceAction(form: FormData) {
  const user = await currentUser();
  if (!user) redirect("/login");
  const parsed = Input.safeParse(Object.fromEntries(form));
  if (!parsed.success) redirect("/onboarding?error=invalid");
  const [row] = await adminRpc().call<{ org_id: string }>("create_workspace", {
    p_user: user.id,
    p_name: parsed.data.name,
    p_kind: parsed.data.kind,
    p_country: parsed.data.country,
  });
  (await cookies()).set("org", row.org_id, { httpOnly: true, sameSite: "lax", secure: true, path: "/" });
  redirect("/sites");
}
