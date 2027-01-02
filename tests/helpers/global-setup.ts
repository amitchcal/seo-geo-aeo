import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

// Rebuilds the test database from the real migrations before the suite runs.
// Needs a disposable Postgres 15+; set TEST_DATABASE_URL (see README).
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("Set TEST_DATABASE_URL to a disposable Postgres database (see README, Testing)");
  const db = new Client({ connectionString: url });
  await db.connect();
  await db.query("drop schema if exists audit cascade; drop schema if exists public cascade; drop schema if exists auth cascade; create schema public;");
  const root = path.resolve(__dirname, "../..");
  await db.query(readFileSync(path.join(root, "supabase/test/auth_stub.sql"), "utf8"));
  for (const f of ["0001_licensing.sql", "0002_sites_and_runs.sql", "0003_runner.sql", "0004_schedules.sql", "0005_owner_access.sql", "0006_quality_and_research.sql", "0007_marks_screens_visitors.sql"]) {
    await db.query(readFileSync(path.join(root, "supabase/migrations", f), "utf8"));
  }
  await db.end();
}
