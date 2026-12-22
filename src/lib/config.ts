// Product name lives here only (open question Q4: final name and domain).
export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME ?? "SiteAudit";
export const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
export const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "support@example.com";
// Postgres schema that holds this module's tables and functions (see supabase/migrations).
export const DB_SCHEMA = "audit";
