// Calm placeholder while the page loads: same layout, no spinner.
export default function Loading() {
  return (
    <main className="mx-auto max-w-5xl px-6 py-10" aria-busy="true" aria-label="Loading">
      <div className="h-8 w-56 rounded bg-rule/60" />
      <div className="mt-3 h-4 w-40 rounded bg-rule/40" />
      <div className="mt-8 h-48 rounded-lg border border-rule bg-surface" />
    </main>
  );
}
