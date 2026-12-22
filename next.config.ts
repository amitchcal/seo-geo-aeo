import type { NextConfig } from "next";

// The app can be embedded in the parent suite: list its origins in
// EMBED_ALLOWED_ORIGINS (space-separated). Default: no framing by other sites.
const frameAncestors = ["'self'", ...(process.env.EMBED_ALLOWED_ORIGINS ?? "").split(/\s+/).filter(Boolean)].join(" ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // pdfkit reads its font files from disk at runtime, so it must not be bundled.
  serverExternalPackages: ["pdfkit"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: `frame-ancestors ${frameAncestors}` },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
