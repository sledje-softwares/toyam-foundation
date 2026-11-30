// Security agent D (2026-11-28): response headers, session cookie flags and request size. The `it.fails` cases are
// open findings (docs/15-security-findings/D-web.md); each starts passing - and so fails here - once it is fixed, so
// turn it into a plain `it` then.
import { beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "@/next.config";

type HeaderRule = { source: string; headers: { key: string; value: string }[] };

async function headerRules(): Promise<HeaderRule[]> {
  const fn = (nextConfig as { headers?: () => Promise<HeaderRule[]> }).headers;
  return fn ? await fn() : [];
}

async function headerFor(key: string): Promise<string | undefined> {
  const rules = await headerRules();
  const all = rules.filter((r) => r.source === "/:path*" || r.source === "/(.*)").flatMap((r) => r.headers);
  return all.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;
}

describe("SEC-WEB-1 security headers (hosted sends none of these)", () => {
  it("SEC-WEB-1a frames are refused (CSP frame-ancestors 'none' or X-Frame-Options DENY)", async () => {
    const csp = (await headerFor("Content-Security-Policy")) ?? "";
    const xfo = (await headerFor("X-Frame-Options")) ?? "";
    expect(/frame-ancestors\s+'none'/.test(csp) || /deny/i.test(xfo)).toBe(true);
  });
  it("SEC-WEB-1b a full Content-Security-Policy (report-only for now) limits script sources", async () => {
    expect(await headerFor("Content-Security-Policy-Report-Only")).toMatch(/script-src/);
  });
  it("SEC-WEB-1c X-Content-Type-Options nosniff and a Referrer-Policy on every page", async () => {
    expect(await headerFor("X-Content-Type-Options")).toBe("nosniff");
    expect(await headerFor("Referrer-Policy")).toBeTruthy();
  });
  it("SEC-WEB-1d Strict-Transport-Security in production (needed once on the firm's own domain)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const prod = (await import("@/next.config")).default as typeof nextConfig;
    const rules = (await prod.headers?.()) ?? [];
    const hsts = rules.flatMap((r) => r.headers).find((h) => h.key === "Strict-Transport-Security")?.value;
    vi.unstubAllEnvs();
    expect(hsts).toMatch(/max-age=\d{7,}/);
  });
  it("SEC-WEB-1e X-Powered-By is switched off", () => {
    expect((nextConfig as { poweredByHeader?: boolean }).poweredByHeader).toBe(false);
  });
});

describe("D72 Permissions-Policy", () => {
  it("allows the microphone for this site only (voice entry); camera and geolocation stay off", async () => {
    const v = (await headerFor("Permissions-Policy")) ?? "";
    expect(v).toContain("microphone=(self)");
    expect(v).toContain("camera=()");
    expect(v).toContain("geolocation=()");
    expect(v).not.toMatch(/microphone=\*/);
  });
});

describe("SEC-WEB-3 server action body limit", () => {
  it("the 11 MB limit applies to every action (template upload needs it)", () => {
    expect(nextConfig.experimental?.serverActions?.bodySizeLimit).toBe("11mb");
  });
  it.todo("SEC-WEB-3 keep large bodies to the template upload (e.g. a route handler) and use the 1 MB default for actions");
});

// ---------------------------------------------------------------------------------------------------------------
// Session cookie flags: what lib/supabase/server.ts and the middleware pass to @supabase/ssr.
// ---------------------------------------------------------------------------------------------------------------
const createServerClient = vi.fn((..._args: unknown[]) => ({ auth: {} }));
vi.mock("@supabase/ssr", () => ({ createServerClient: (...a: unknown[]) => createServerClient(...a), createBrowserClient: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: vi.fn() }) }));

describe("SEC-WEB-4 session cookie flags", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    createServerClient.mockClear();
  });

  it("SEC-WEB-4 the server client asks for Secure auth cookies (hosted Set-Cookie has no Secure flag)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { createClient } = await import("@/lib/supabase/server");
    await createClient();
    vi.unstubAllEnvs();
    const opts = createServerClient.mock.calls[0]?.[2] as { cookieOptions?: { secure?: boolean } } | undefined;
    expect(opts?.cookieOptions?.secure).toBe(true);
  });

  it("uses the anon key, never a service-role key", async () => {
    const { createClient } = await import("@/lib/supabase/server");
    await createClient();
    expect(createServerClient.mock.calls[0]?.[1]).toBe("anon");
  });
});
