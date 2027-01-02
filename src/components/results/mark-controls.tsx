"use client";
import { useActionState } from "react";
import { markFindingAction } from "@/app/runs/[id]/actions";
import { inputClass } from "@/components/ui";

const button = "rounded-md border border-rule bg-surface px-3 py-1.5 text-sm font-medium hover:bg-paper disabled:opacity-60";

/** Accept an issue as it is, or say the audit got it wrong. Applies to later audits of this site too. */
export function MarkControls({ runId, checkId, marked }: { runId: string; checkId: string; marked: boolean }) {
  const [state, action, pending] = useActionState(markFindingAction.bind(null, runId, checkId), null);
  return (
    <form action={action} className="border-t border-rule pt-3">
      {marked ? (
        <button name="kind" value="clear" disabled={pending} className={button}>Put back on the list</button>
      ) : (
        <details>
          <summary className="cursor-pointer font-medium text-accent">Not going to fix this?</summary>
          <p className="mt-2 text-ink-muted">It leaves your to-do list and fix plans, now and in later audits. Your score stays the same. It comes back if it gets worse.</p>
          <label className="mt-3 block"><span className="font-medium">Reason (optional)</span><input name="note" maxLength={300} className={`mt-1 ${inputClass}`} /></label>
          <span className="mt-3 flex flex-wrap gap-3">
            <button name="kind" value="accepted" disabled={pending} className={button}>Accept as it is</button>
            <button name="kind" value="false_alarm" disabled={pending} className={button}>It’s a false alarm</button>
          </span>
        </details>
      )}
      {state?.error && <p role="alert" className="mt-2 text-critical">{state.error}</p>}
    </form>
  );
}
