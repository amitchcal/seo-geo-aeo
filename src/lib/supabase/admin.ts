import "server-only";

// Service-role client: server code only. Never import from a client component.
export { adminRpc, supabaseAdmin } from "./service";
