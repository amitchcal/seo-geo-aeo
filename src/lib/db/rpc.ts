// A minimal "call a SQL function" interface. The app uses Supabase's RPC;
// tests use node-postgres against the same migrations.

export interface Rpc {
  /** Calls a set-returning or scalar SQL function and returns its rows. */
  call<T = Record<string, unknown>>(fn: string, args: Record<string, unknown>): Promise<T[]>;
}

export class RpcError extends Error {
  constructor(public fn: string, message: string) {
    super(`${fn}: ${message}`);
  }
}
