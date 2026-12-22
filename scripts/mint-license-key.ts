// Mints license keys and prints them once. Only the hash is stored.
// Usage: npx tsx scripts/mint-license-key.ts <plan_code> <days> [count] [note]
// Needs DATABASE_URL (Supabase connection string) and LICENSE_KEY_PEPPER.
import { Client } from "pg";
import { generateLicenseKey, hashLicenseKey } from "../src/lib/licensing/license-keys";

async function main() {
  const [plan, days, count = "1", note = null] = process.argv.slice(2);
  if (!plan || !days) throw new Error("Usage: mint-license-key.ts <plan_code> <days> [count] [note]");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  for (let i = 0; i < Number(count); i++) {
    const key = generateLicenseKey();
    await db.query("insert into license_keys(key_hash, plan_code, duration_days, note) values ($1, $2, $3, $4)", [
      hashLicenseKey(key), plan, Number(days), note,
    ]);
    console.log(key);
  }
  await db.end();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
