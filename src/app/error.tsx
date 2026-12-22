"use client";
import Link from "next/link";
import { useEffect } from "react";

// Any unexpected error on a page. Plain words, a retry, and a way back; no technical detail.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <main className="mx-auto max-w-xl px-6 py-24">
      <h1 className="text-3xl font-semibold">Something went wrong on our side</h1>
      <p className="mt-3 text-ink-muted">Your sites and reports are safe. Please try again. If it keeps happening, contact support{error.digest ? ` and mention code ${error.digest}` : ""}.</p>
      <div className="mt-8 flex items-center gap-6">
        <button onClick={reset} className="rounded-md bg-accent px-5 py-2.5 font-medium text-white hover:opacity-90">Try again</button>
        <Link href="/sites" className="text-sm text-accent underline underline-offset-4">Go to your sites</Link>
      </div>
    </main>
  );
}
