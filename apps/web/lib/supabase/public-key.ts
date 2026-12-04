/**
 * NEXT_PUBLIC_SUPABASE_ANON_KEY is inlined into the JavaScript every visitor downloads, so it must be the publishable
 * (`sb_publishable_…`) or legacy anon JWT, never a secret / service-role key (rule 4). The 2026-12-02 build shipped
 * the project's secret key: Supabase refused it in the browser (report Preview / Generate 401) and it was public.
 * Checked when next.config loads (the build fails) and again in supabaseEnv(). No imports: next.config loads it.
 */
export function publicKeyProblem(key: string | undefined): string | null {
  const k = (key ?? "").trim();
  if (!k) return null; // missing is reported by supabaseEnv() with its own message
  if (k.startsWith("sb_secret_")) {
    return "NEXT_PUBLIC_SUPABASE_ANON_KEY is a secret key (sb_secret_…). Use the publishable key (sb_publishable_…): this value is shipped to every browser.";
  }
  const parts = k.split(".");
  if (parts.length === 3 && parts[0].startsWith("eyJ")) {
    let role: unknown;
    try {
      const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      role = (JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))) as { role?: unknown }).role;
    } catch {
      return "NEXT_PUBLIC_SUPABASE_ANON_KEY looks like a JWT but its payload cannot be read.";
    }
    if (role !== "anon") {
      return `NEXT_PUBLIC_SUPABASE_ANON_KEY is a JWT with role "${String(role)}", not "anon". Use the publishable or anon key: this value is shipped to every browser.`;
    }
  }
  return null;
}
