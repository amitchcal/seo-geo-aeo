import type { Metadata } from "next";
import { APP_NAME } from "@/lib/config";
import "./globals.css";

// System fonts: a Google Fonts download at build time made Vercel builds fail at random.
const fonts = {
  "--font-plex": '"IBM Plex Sans", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif',
  "--font-serif": '"Source Serif 4", Georgia, Cambria, "Times New Roman", serif',
} as React.CSSProperties;

export const metadata: Metadata = {
  title: { default: APP_NAME, template: `%s · ${APP_NAME}` },
  description: "Clear search, AI and website quality audits with fix plans you can hand to Claude Code or Codex.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body style={fonts} className="antialiased min-h-screen">{children}</body>
    </html>
  );
}
