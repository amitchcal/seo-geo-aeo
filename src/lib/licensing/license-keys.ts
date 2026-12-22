import { createHash, randomBytes } from "node:crypto";

// Keys look like AUD-7K3M-Q9XP-2HTR-WC5D. Only a peppered SHA-256 hash is stored.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O/1/I

export function generateLicenseKey(): string {
  const bytes = randomBytes(16);
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]);
  const groups = [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join(""));
  return `AUD-${groups.join("-")}`;
}

/** Accepts the key as a customer might paste it: any case, spaces, missing dashes. */
export function normalizeLicenseKey(input: string): string | null {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const body = raw.startsWith("AUD") ? raw.slice(3) : raw;
  if (body.length !== 16 || [...body].some((c) => !ALPHABET.includes(c))) return null;
  return `AUD-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(12)}`;
}

export function hashLicenseKey(key: string, pepper = process.env.LICENSE_KEY_PEPPER): string {
  if (!pepper) throw new Error("LICENSE_KEY_PEPPER is not configured");
  return createHash("sha256").update(`${pepper}:${key}`).digest("hex");
}
