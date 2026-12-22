import Link from "next/link";
import { APP_NAME } from "@/lib/config";

// Shown for unknown addresses, and for sites or audits that belong to another workspace.
export default function NotFound() {
  return (
    <main className="mx-auto max-w-xl px-6 py-24">
      <p className="font-serif text-lg font-semibold">{APP_NAME}</p>
      <h1 className="mt-8 text-3xl font-semibold">We couldn&apos;t find that page</h1>
      <p className="mt-3 text-ink-muted">The site or audit may have been removed, or it belongs to a workspace you&apos;re not part of.</p>
      <Link href="/sites" className="mt-8 inline-block rounded-md bg-accent px-5 py-2.5 font-medium text-white hover:opacity-90">Go to your sites</Link>
    </main>
  );
}
