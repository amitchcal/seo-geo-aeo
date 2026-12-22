import "server-only";
import { cookies } from "next/headers";
import { supabaseServer } from "@/lib/supabase/server";

export interface Workspace {
  id: string;
  name: string;
  kind: "business" | "agency";
  role: "owner" | "admin" | "member";
}

/**
 * The signed-in user's current workspace. Reads through row-level security,
 * so a forged "org" cookie can only select a workspace the user belongs to.
 */
export async function currentWorkspace(): Promise<Workspace | null> {
  const supabase = await supabaseServer();
  const { data } = await supabase
    .from("memberships")
    .select("role, organizations(id, name, kind)")
    .order("created_at");
  const list = (data ?? []).flatMap((m) => {
    const o = m.organizations as unknown as { id: string; name: string; kind: Workspace["kind"] } | null;
    return o ? [{ ...o, role: m.role as Workspace["role"] }] : [];
  });
  if (list.length === 0) return null;
  const wanted = (await cookies()).get("org")?.value;
  return list.find((w) => w.id === wanted) ?? list[0];
}

/** For pages: the signed-in user and workspace, or a redirect to sign-in / onboarding. */
export async function requireWorkspace() {
  const { redirect } = await import("next/navigation");
  const { currentUser } = await import("@/lib/supabase/server");
  const user = await currentUser();
  if (!user) redirect("/login");
  const ws = await currentWorkspace();
  if (!ws) redirect("/onboarding");
  return { user: user!, workspace: ws! };
}
