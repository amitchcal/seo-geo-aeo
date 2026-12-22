import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { APP_NAME } from "@/lib/config";

// Small set of shared building blocks. Plain, quiet, one accent.

export function Button({ variant = "primary", className = "", ...props }: ComponentProps<"button"> & { variant?: "primary" | "quiet" }) {
  const base = "inline-flex items-center justify-center rounded-md px-4 py-2.5 text-sm font-medium transition-colors disabled:opacity-60";
  const look = variant === "primary"
    ? "bg-accent text-accent-ink hover:bg-[#0b3c48]"
    : "border border-rule bg-surface text-ink hover:bg-paper";
  return <button className={`${base} ${look} ${className}`} {...props} />;
}

export function LinkButton({ href, children, variant = "primary" }: { href: string; children: ReactNode; variant?: "primary" | "quiet" }) {
  const look = variant === "primary"
    ? "bg-accent text-accent-ink hover:bg-[#0b3c48]"
    : "border border-rule bg-surface text-ink hover:bg-paper";
  return <Link href={href} className={`inline-flex items-center rounded-md px-4 py-2.5 text-sm font-medium ${look}`}>{children}</Link>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-sm font-medium text-ink">{label}</span>
      {hint && <span className="mt-0.5 block text-sm text-ink-muted">{hint}</span>}
      <span className="mt-2 block">{children}</span>
    </label>
  );
}

export const inputClass = "w-full rounded-md border border-rule bg-surface px-3 py-2.5 text-base text-ink placeholder:text-ink-muted/70 focus:border-accent";

/** A plain notice: what happened and the next step. tone=critical uses the signal colour. */
export function Notice({ title, children, action, tone = "neutral" }: {
  title: string; children?: ReactNode; action?: { label: string; href: string }; tone?: "neutral" | "critical";
}) {
  const look = tone === "critical" ? "border-critical/40 bg-critical-soft" : "border-rule bg-accent-soft";
  return (
    <div role="status" className={`rounded-md border ${look} px-4 py-3`}>
      <p className="font-medium">{title}</p>
      {children && <p className="mt-1 text-sm text-ink-muted">{children}</p>}
      {action && <Link href={action.href} className="mt-2 inline-block text-sm font-medium text-accent underline underline-offset-4">{action.label}</Link>}
    </div>
  );
}

export function AppHeader({ workspace }: { workspace?: string }) {
  return (
    <header className="border-b border-rule bg-surface">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
        <Link href="/sites" className="font-serif text-lg font-semibold">{APP_NAME}</Link>
        <nav className="flex items-center gap-6 text-sm">
          {workspace && <span className="text-ink-muted">{workspace}</span>}
          <Link href="/sites" className="hover:text-accent">Sites</Link>
          <Link href="/settings/plan" className="hover:text-accent">Plan and usage</Link>
          <form action="/auth/signout" method="post"><button className="hover:text-accent">Sign out</button></form>
        </nav>
      </div>
    </header>
  );
}
