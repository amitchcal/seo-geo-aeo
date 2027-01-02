import { JOBS, type JobKind } from "@/lib/queue";

// Collects jobs that are still waiting: normally none, because the website starts them directly.

export interface PickupDeps {
  /** Ids in the table still 'queued' and created before the given time, oldest first. */
  waiting: (table: string, before: Date) => Promise<string[]>;
  start: (kind: JobKind, id: string) => Promise<void>;
  now?: Date;
}

/** Leaves the website 30 seconds to start a job itself. One job failing to start doesn't stop the others. */
export async function pickUpWaiting(d: PickupDeps): Promise<{ started: number; errors: string[] }> {
  const before = new Date((d.now ?? new Date()).getTime() - 30_000);
  const out = { started: 0, errors: [] as string[] };
  for (const kind of Object.keys(JOBS) as JobKind[]) {
    for (const id of await d.waiting(JOBS[kind].table, before)) {
      try { await d.start(kind, id); out.started++; } catch (e) { out.errors.push(`${kind} ${id}: ${e instanceof Error ? e.message : e}`); }
    }
  }
  return out;
}
