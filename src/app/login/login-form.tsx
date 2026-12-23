"use client";
import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { Button, Field, Notice, inputClass } from "@/components/ui";

export function LoginForm({ next, error }: { next: string; error?: string }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed" | "limited">("idle");
  const redirectTo = () => `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;

  async function sendLink(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const { error } = await supabaseBrowser().auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo() } });
    setState(!error ? "sent" : error.status === 429 ? "limited" : "failed");
  }

  async function google() {
    await supabaseBrowser().auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectTo() } });
  }

  if (state === "sent") {
    return (
      <Notice title="Check your email">
        We sent a sign-in link to {email}. It works once, expires in an hour, and must be opened in this same browser.
      </Notice>
    );
  }
  return (
    <div className="space-y-6">
      {error && <Notice tone="critical" title="That sign-in link didn't work">It may have expired or been used already, or it was opened in a different browser from the one that asked for it. Send a new one below and open it in this same browser.</Notice>}
      {state === "limited" && <Notice tone="critical" title="Too many links sent">We&apos;ve sent several sign-in links in a short time. Please wait a few minutes, then try again.</Notice>}
      {state === "failed" && <Notice tone="critical" title="We couldn't send the link">Check the email address and try again.</Notice>}
      <form onSubmit={sendLink} className="space-y-4">
        <Field label="Email">
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} placeholder="you@company.com" />
        </Field>
        <Button type="submit" className="w-full" disabled={state === "sending"}>
          {state === "sending" ? "Sending…" : "Email me a sign-in link"}
        </Button>
      </form>
      <div className="flex items-center gap-3 text-sm text-ink-muted"><span className="h-px flex-1 bg-rule" />or<span className="h-px flex-1 bg-rule" /></div>
      <Button variant="quiet" className="w-full" onClick={google}>Continue with Google</Button>
    </div>
  );
}
