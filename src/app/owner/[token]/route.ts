import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";

// Private owner link: /owner/<token>. Signs the owner in without any login screen
// and remembers it in this browser. No email is sent; the session is made server-side.
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const fail = () => NextResponse.redirect(new URL("/", req.url));
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return fail();

  const hash = createHash("sha256").update(token).digest("hex");
  const admin = supabaseAdmin();
  const { data: row } = await admin.from("owner_access").select("email").eq("token_hash", hash).is("revoked_at", null).maybeSingle();
  if (!row) return fail();

  const { data: link, error } = await admin.auth.admin.generateLink({ type: "magiclink", email: row.email });
  if (error || !link?.properties?.hashed_token) return fail();

  const supabase = await supabaseServer();
  const { error: otpError } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: link.properties.hashed_token });
  if (otpError) return fail();

  const res = NextResponse.redirect(new URL("/start", req.url));
  res.cookies.set("owner", "1", { httpOnly: false, sameSite: "lax", secure: true, path: "/", maxAge: 60 * 60 * 24 * 400 });
  return res;
}
