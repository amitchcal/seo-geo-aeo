import type { Metadata } from "next";
import { LoginForm } from "./login-form";
import { APP_NAME } from "@/lib/config";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  return (
    <main className="mx-auto max-w-md px-6 py-20">
      <h1 className="text-3xl font-semibold">Sign in to {APP_NAME}</h1>
      <p className="mt-3 text-ink-muted">We’ll email you a sign-in link. No password to remember.</p>
      <div className="mt-8">
        <LoginForm next={next?.startsWith("/") ? next : "/start"} error={error} />
      </div>
    </main>
  );
}
