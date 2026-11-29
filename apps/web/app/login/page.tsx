import { redirect } from "next/navigation";
import { getCurrentProfile, STAFF_ROLES } from "@/lib/auth";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";
import { WipeFileCacheOnMount } from "@/components/file-cache/sign-out-form";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in · Toyam Investigation and Valuation" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string | string[] }>;
}) {
  const { error, next: rawNext } = await searchParams;
  // Page to return to after sign-in (set by the middleware); anything unsafe becomes /dashboard.
  const next = safeNext(rawNext);
  const profile = await getCurrentProfile();
  if (profile && STAFF_ROLES.includes(profile.role)) redirect(next);

  let initialError: string | null = null;
  if (error === "field" || profile) {
    // Signed in but not allowed here (field user): end the session.
    const supabase = await createClient();
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    initialError = "Field staff use the Android app. This web app is for office staff.";
  }

  const year = new Date().getFullYear();

  return (
    <div className="login-root flex min-h-screen min-h-[100dvh] flex-col px-4 sm:px-6">
      {/* Top space scales with the screen height; short landscape phones get a small fixed gap. */}
      <main className="flex flex-1 flex-col items-center pb-8 pt-[max(1.75rem,7vh)] sm:pt-[max(2.5rem,11vh)] [@media(max-height:520px)]:pt-6">
        {/* Wordmark in the letterhead style (reports use the same orange, #E36C0A).
            Stacked on phones and tablets; one line only from lg, where it fits (~1000 px). */}
        <header className="w-full max-w-[420px] text-center lg:max-w-none">
          <p className="login-wordmark flex flex-col items-center gap-1.5 lg:flex-row lg:items-baseline lg:justify-center lg:gap-3">
            <span className="text-[clamp(2.25rem,12vw,2.75rem)] font-bold leading-none tracking-[0.01em] text-[#E36C0A] sm:text-[3.25rem] lg:text-[3.5rem]">
              TOYAM
            </span>
            <span className="text-balance text-[clamp(0.8rem,3.9vw,0.95rem)] font-bold leading-snug text-[#111111] sm:text-[1.15rem] lg:text-[1.3rem]">
              INVESTIGATION AND VALUATION PRIVATE LIMITED
            </span>
          </p>
          <div aria-hidden="true" className="mx-auto mt-4 h-px w-24 bg-gradient-to-r from-transparent via-slate-300 to-transparent sm:mt-5" />
        </header>

        {/* Sign-in card. */}
        <div className="mt-7 w-full max-w-[420px] sm:mt-10 lg:mt-12 [@media(max-height:520px)]:mt-5">
          <div className="rounded-[24px] border border-white/80 bg-white/80 px-5 pb-7 pt-6 shadow-[0_1px_1px_rgb(15_23_42/0.04),0_20px_50px_-12px_rgb(15_23_42/0.16)] backdrop-blur-xl min-[380px]:px-6 min-[380px]:pb-8 min-[380px]:pt-7 sm:rounded-[28px] sm:px-9 sm:pb-10 sm:pt-9">
            <span className="mx-auto flex w-fit items-center gap-1.5 rounded-full bg-primary-soft px-3 py-1 text-xs font-semibold tracking-wide text-primary ring-1 ring-blue-200">
              <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6">
                <circle cx="8" cy="5.5" r="2.5" />
                <path d="M3 13.5c.6-2.4 2.6-3.8 5-3.8s4.4 1.4 5 3.8" strokeLinecap="round" />
              </svg>
              Staff Portal
            </span>
            <h1 className="mt-4 text-center text-[1.4rem] font-semibold tracking-tight sm:mt-5 sm:text-[1.6rem]">Sign in to your account</h1>
            <LoginForm initialError={initialError} next={next} />
          </div>

          <div className="mt-6 space-y-2 text-balance text-center text-sm text-text-muted">
            <p>Forgot your password? Ask your administrator to reset it.</p>
            <p className="flex items-center justify-center gap-1.5 text-xs">
              <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6">
                <rect x="3" y="7" width="10" height="7" rx="1.5" />
                <path d="M5.5 7V5a2.5 2.5 0 015 0v2" />
              </svg>
              Field staff use the Android app.
            </p>
          </div>
        </div>
      </main>

      <footer className="pb-[calc(1.25rem+var(--safe-bottom))] text-balance text-center text-xs text-slate-500 sm:text-right">
        © {year} Toyam Investigation and Valuation Private Limited
      </footer>
      <WipeFileCacheOnMount />
    </div>
  );
}
