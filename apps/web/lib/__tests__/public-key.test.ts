import { afterEach, describe, expect, it, vi } from "vitest";
import { publicKeyProblem } from "@/lib/supabase/public-key";

const jwt = (payload: object) =>
  `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${btoa(JSON.stringify(payload)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}.sig`;

describe("publicKeyProblem: the browser key must never be a secret key", () => {
  it("accepts a publishable key and a legacy anon JWT", () => {
    expect(publicKeyProblem("sb_publishable_abc123")).toBeNull();
    expect(publicKeyProblem(jwt({ iss: "supabase", role: "anon" }))).toBeNull();
  });
  it("rejects a secret key", () => {
    expect(publicKeyProblem("sb_secret_abc123")).toMatch(/secret key/);
    expect(publicKeyProblem("  sb_secret_abc123\n")).toMatch(/secret key/);
  });
  it("rejects a service_role JWT and an unreadable JWT", () => {
    expect(publicKeyProblem(jwt({ role: "service_role" }))).toMatch(/service_role/);
    expect(publicKeyProblem("eyJx.%%%.sig")).toMatch(/cannot be read/);
  });
  it("leaves a missing key to supabaseEnv()", () => {
    expect(publicKeyProblem(undefined)).toBeNull();
    expect(publicKeyProblem("")).toBeNull();
  });
});

describe("supabaseEnv and next.config refuse a secret key", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  it("supabaseEnv throws", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_secret_abc123");
    const { supabaseEnv } = await import("@/lib/supabase/env");
    expect(() => supabaseEnv()).toThrow(/secret key/);
  });
  it("loading next.config throws (the build stops)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_secret_abc123");
    vi.resetModules();
    await expect(import("@/next.config")).rejects.toThrow(/secret key/);
  });
});
