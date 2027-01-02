"use client";
import { useActionState } from "react";
import { quickAuditAction } from "./actions";
import { Button, Notice, inputClass } from "@/components/ui";

export function QuickAuditForm() {
  const [state, action, pending] = useActionState(quickAuditAction, null);
  return (
    <form action={action} className="space-y-4">
      {state?.error && <Notice tone="critical" title="The audit didn't start">{state.error}</Notice>}
      <label className="block">
        <span className="sr-only">Website address</span>
        <input name="url" required inputMode="url" autoComplete="url" autoFocus className={inputClass} placeholder="yourbusiness.com" />
      </label>
      <Button type="submit" disabled={pending} className="w-full">{pending ? "Starting the audit…" : "Run the full audit"}</Button>
      <p className="text-sm text-ink-muted">Checks search, answer engines, AI assistants and website quality on about 25 to 50 pages. It usually takes a few minutes, and the page updates by itself.</p>
    </form>
  );
}
