"use client";
import { useActionState } from "react";
import { addSiteAction } from "../actions";
import { Button, Field, Notice, inputClass } from "@/components/ui";

export function AddSiteForm() {
  const [state, action, pending] = useActionState(addSiteAction, null);
  const limit = state?.reason === "site_limit";
  return (
    <form action={action} className="space-y-6">
      {state?.error && (
        <Notice tone="critical" title={limit ? "All your sites are in use" : "We couldn't add this site"}
          action={limit ? { label: "Get more sites", href: "/settings/plan" } : undefined}>
          {state.error}
        </Notice>
      )}
      <Field label="Website address" hint="For example, acmeinteriors.in">
        <input name="url" required inputMode="url" autoComplete="url" className={inputClass} placeholder="yourbusiness.com" />
      </Field>
      <Field label="Name (optional)" hint="How this site appears in your list. We'll use the address if you leave it blank.">
        <input name="label" maxLength={120} className={inputClass} />
      </Field>
      <div className="rounded-md border border-rule bg-surface p-4 text-sm">
        <p className="font-medium">Have the website&apos;s code? (optional)</p>
        <p className="mt-1 text-ink-muted">Connecting your code repository unlocks deeper checks, such as missing tags in templates. You can add it later from the site page.</p>
      </div>
      <Button type="submit" disabled={pending} className="w-full">{pending ? "Checking your site…" : "Save site"}</Button>
    </form>
  );
}
