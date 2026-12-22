import type { Metadata } from "next";

export const metadata: Metadata = { title: "Terms of service" };

// [PLACEHOLDER: legal text to be supplied by counsel]
export default function Page() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-3xl font-semibold">Terms of service</h1>
      <p className="mt-6 rounded-md border border-rule bg-surface p-4 text-ink-muted">
        [PLACEHOLDER: legal text to be supplied by counsel]
      </p>
    </main>
  );
}
