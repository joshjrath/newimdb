import type { NextConfig } from "next";

/**
 * Everything in this app is private. These headers are defence in depth only;
 * the real protection is the server-side owner check on every page and API route.
 */
const privateHeaders = [
  { key: "Cache-Control", value: "private, no-store, max-age=0, must-revalidate" },
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet, noimageindex" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // the microphone is allowed for this site only (voice notes); never for embedded content
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      // Next.js needs inline scripts for hydration; all images are proxied through /api/poster.
      "script-src 'self' 'unsafe-inline'" + (process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""),
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  // Separate build folders let several local previews run at once (never used in production).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  serverExternalPackages: ["better-sqlite3"],
  /**
   * Short aliases (Sprint 05 navigation): typed or remembered paths land on the page that owns
   * them. Nothing here moves an existing route; temporary (307) so they can change later.
   */
  async redirects() {
    return [
      ["/settings", "/studio/settings"], ["/health", "/studio/health"], ["/devices", "/studio/devices"], ["/sync", "/studio/devices"],
      ["/connections", "/studio/connections"], ["/imports", "/studio/imports"], ["/trash", "/studio/recently-deleted"], ["/add", "/studio/new"],
      ["/insights", "/stats"], ["/timeline", "/history"], ["/time-machine", "/history"], ["/drafts", "/arena/drafts"],
      ["/tournaments", "/arena/tournaments"], ["/matchups", "/arena/matchups"], ["/universes", "/franchises"], ["/universe", "/franchises"],
    ].map(([source, destination]) => ({ source, destination, permanent: false }));
  },
  async headers() {
    return [{ source: "/:path*", headers: privateHeaders }];
  },
};

export default nextConfig;
