"use client";
import { useActionState } from "react";
import { startResearchAction } from "./actions";
import { Button, Field, inputClass, Notice } from "@/components/ui";

export function ResearchForm({ siteId, initial }: { siteId: string; initial: { brand: string; offer: string; market: string; rivals: string } }) {
  const [state, action, pending] = useActionState(startResearchAction.bind(null, siteId), null);
  return (
    <form action={action} className="space-y-5">
      {state?.error && <Notice tone="critical" title="The research didn't start">{state.error}</Notice>}
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Business name" hint="As customers write it"><input name="brand" required maxLength={80} defaultValue={initial.brand} className={inputClass} /></Field>
        <Field label="Where customers are" hint="Country or city"><input name="market" required maxLength={80} defaultValue={initial.market} className={inputClass} /></Field>
      </div>
      <Field label="What it sells" hint="A few plain words"><input name="offer" required maxLength={300} defaultValue={initial.offer} className={inputClass} /></Field>
      <Field label="Rival websites" hint="Up to 3, separated by commas. Optional."><input name="rivals" defaultValue={initial.rivals} className={inputClass} /></Field>
      <Button type="submit" disabled={pending}>{pending ? "Starting…" : "Run market research"}</Button>
      <p className="text-sm text-ink-muted">Uses your Claude credit, estimated at about US$1 a report; it stops asking questions at US$2. It asks 15 buyer questions three times each, so it can take up to 20 minutes.</p>
    </form>
  );
}
