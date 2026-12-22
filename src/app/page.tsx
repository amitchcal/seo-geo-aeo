import Link from "next/link";
import { APP_NAME } from "@/lib/config";
import { LinkButton } from "@/components/ui";

// Marketing page: placeholder copy until positioning is final (Phase 8).
export default function Home() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-24">
      <p className="text-sm font-medium text-accent">{APP_NAME}</p>
      <h1 className="mt-3 text-4xl font-semibold leading-tight">Find what stops search engines and AI assistants from recommending your website, and get a fix plan.</h1>
      <dl className="mt-10 space-y-5 text-ink">
        <div><dt className="font-medium">SEO</dt><dd className="text-ink-muted">How easily search engines like Google can find, read and rank your pages.</dd></div>
        <div><dt className="font-medium">AEO (answer engine optimization)</dt><dd className="text-ink-muted">How well your pages answer questions, so tools like Google’s AI answers and ChatGPT can quote them.</dd></div>
        <div><dt className="font-medium">GEO (generative engine optimization)</dt><dd className="text-ink-muted">How likely AI assistants are to trust, cite and recommend your business.</dd></div>
      </dl>
      <div className="mt-10 flex items-center gap-6">
        <LinkButton href="/login">Start free audit</LinkButton>
        <Link href="/login" className="text-sm text-accent underline underline-offset-4">Sign in</Link>
      </div>
      <footer className="mt-24 flex gap-6 text-sm text-ink-muted">
        <Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link>
      </footer>
    </main>
  );
}
