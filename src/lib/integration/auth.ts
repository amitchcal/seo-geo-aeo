import { createHash, timingSafeEqual } from "node:crypto";

// Server-to-server auth for the parent product: "Authorization: Bearer <key>".
// INTEGRATION_API_KEYS holds one or more comma-separated keys so a key can be
// rotated without downtime.

export function checkIntegrationKey(header: string | null, configured = process.env.INTEGRATION_API_KEYS ?? ""): boolean {
  const presented = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!presented) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  const p = digest(presented);
  return configured
    .split(",")
    .map((k) => k.trim())
    .filter((k) => k.length >= 32) // refuse short keys outright
    .some((k) => timingSafeEqual(digest(k), p));
}
