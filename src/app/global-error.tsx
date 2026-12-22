"use client";

// Last-resort error screen when the root layout itself fails. Inline styles: the app's CSS may not have loaded.
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, background: "#f7f5f0", color: "#1c2733", fontFamily: "Helvetica, Arial, sans-serif" }}>
        <main style={{ maxWidth: 560, margin: "0 auto", padding: "96px 24px" }}>
          <h1 style={{ fontFamily: "Georgia, serif", fontWeight: 600 }}>Something went wrong on our side</h1>
          <p style={{ color: "#556372" }}>Your sites and reports are safe. Please try again in a moment.</p>
          <button onClick={reset} style={{ background: "#0f4c5c", color: "#fff", border: 0, borderRadius: 6, padding: "10px 18px", fontSize: 15 }}>Try again</button>
        </main>
      </body>
    </html>
  );
}
