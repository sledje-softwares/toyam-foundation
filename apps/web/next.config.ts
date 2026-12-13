import type { NextConfig } from "next";
import { publicKeyProblem } from "./lib/supabase/public-key";

const isProd = process.env.NODE_ENV === "production";

// The browser key is inlined into the bundle: refuse to build with a secret / service-role key.
const keyProblem = publicKeyProblem(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
if (keyProblem) throw new Error(keyProblem);

// Origins the app really talks to: itself (fonts, workers), Supabase (REST, auth, storage, realtime websocket) and
// the R2 endpoint that presigned evidence links point at (fetched by the browser file cache and the report build).
function supabaseOrigins(): string[] {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return [];
  try {
    const u = new URL(raw);
    return [u.origin, `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}`];
  } catch {
    return [];
  }
}

// Report-only for now (SEC-WEB-1): Next.js inlines bootstrap scripts, so script-src needs 'unsafe-inline' until a
// nonce-based policy is built. Watch the reports before enforcing.
const cspReportOnly = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'" + (isProd ? "" : " 'unsafe-eval'"),
  "style-src 'self' 'unsafe-inline'",
  // D89: OpenStreetMap tiles on /tracks (Leaflet loads them as <img>).
  "img-src 'self' blob: data: https://tile.openstreetmap.org",
  "font-src 'self' data:",
  `connect-src ${["'self'", ...supabaseOrigins(), "https://*.r2.cloudflarestorage.com"].join(" ")}`,
  "worker-src 'self' blob:",
  "frame-src 'self' blob:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  // Enforced: framing only. The full policy above is report-only.
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "Content-Security-Policy-Report-Only", value: cspReportOnly },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Insurer report templates (.docx, up to 10 MB) are uploaded through a server action.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async redirects() {
    return [{ source: "/audit-log", destination: "/admin/audit-log", permanent: false }];
  },
};

export default nextConfig;
