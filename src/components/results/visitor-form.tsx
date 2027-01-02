"use client";
import { useActionState } from "react";
import { startVisitorReviewAction } from "@/app/runs/[id]/actions";
import { Button, Notice } from "@/components/ui";

export function VisitorForm({ runId, again }: { runId: string; again: boolean }) {
  const [state, action, pending] = useActionState(startVisitorReviewAction.bind(null, runId), null);
  return (
    <form action={action} className="space-y-3">
      {state?.error && <Notice tone="critical" title="The review didn't start">{state.error}</Notice>}
      <Button type="submit" variant={again ? "quiet" : "primary"} disabled={pending}>{pending ? "Starting…" : again ? "Review again" : "Review as four visitors"}</Button>
      <p className="text-sm text-ink-muted">Uses your Claude credit, estimated at under US$0.25 a review. It takes a minute or two.</p>
    </form>
  );
}
