import type { Rpc } from "@/lib/db/rpc";
import { hashLicenseKey, normalizeLicenseKey } from "./license-keys";

export type RedeemOutcome =
  | { ok: true; planCode: string; periodEnd: string }
  | { ok: false; reason: "invalid_format" | "invalid_key" | "already_redeemed" | "managed_by_parent" | "rate_limited" };

export const REDEEM_MESSAGES: Record<string, string> = {
  invalid_format: "That doesn't look like a license key. Keys look like AUD-XXXX-XXXX-XXXX-XXXX.",
  invalid_key: "We couldn't find that key. Check it was copied in full and try again.",
  already_redeemed: "This key has already been used. Contact us if you think that's a mistake.",
  managed_by_parent: "This workspace's plan is managed by your main account. Change it there, or use the key on another workspace.",
  rate_limited: "Too many attempts. Please wait 10 minutes and try again.",
};

export async function redeemLicense(
  db: Rpc,
  opts: { orgId: string; userId: string; key: string; pepper?: string },
): Promise<RedeemOutcome> {
  // 10 attempts per user per 10 minutes, to stop key guessing.
  const [rl] = await db.call<{ hit_rate_limit: boolean }>("hit_rate_limit", {
    p_key: `redeem:${opts.userId}`,
    p_limit: 10,
    p_window_seconds: 600,
  });
  if (!(rl?.hit_rate_limit ?? rl)) return { ok: false, reason: "rate_limited" };

  const key = normalizeLicenseKey(opts.key);
  if (!key) return { ok: false, reason: "invalid_format" };
  const [row] = await db.call<{ ok: boolean; reason: string; plan_code: string; period_end: string }>(
    "redeem_license",
    { p_org: opts.orgId, p_user: opts.userId, p_key_hash: hashLicenseKey(key, opts.pepper) },
  );
  if (!row.ok) return { ok: false, reason: row.reason as never };
  return { ok: true, planCode: row.plan_code, periodEnd: row.period_end };
}
