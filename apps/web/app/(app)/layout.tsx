import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentProfile, redirectToLogin, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { navItemsFor, type NavBadge } from "@/lib/nav";
import { Toaster } from "@/components/ui/toaster";
import { UxProvider } from "@/components/ui/ux-provider";
import { FileCacheProvider } from "@/components/file-cache/provider";
import { AppShell } from "@/components/app-shell";
import { AppSidebar } from "@/components/app-sidebar";
import { CommandPalette, CommandTrigger } from "@/components/command/command-palette";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const profile = await getCurrentProfile();
  if (!profile) return redirectToLogin();
  // Field users never use the web app.
  if (!STAFF_ROLES.includes(profile.role)) redirect("/login?error=field");

  const items = navItemsFor(profile.role);
  // Counts for nav badges, only for items this role sees. { intake: n } shows next to "Intake".
  const badges: Partial<Record<NavBadge, number>> = {};
  const supabase = await createClient();
  const [intake, failedMail] = await Promise.all([
    items.some((i) => i.badge === "intake")
      ? supabase.from("intake_extractions").select("id", { count: "exact", head: true }).eq("status", "pending_review")
      : null,
    items.some((i) => i.badge === "failedMail")
      ? supabase.from("emails").select("id", { count: "exact", head: true }).in("status", ["failed", "retry_requested"])
      : null,
  ]);
  if (intake?.count) badges.intake = intake.count;
  if (failedMail?.count) badges.failedMail = failedMail.count;

  return (
    <UxProvider>
      <AppShell
        brand={
          <Link href="/dashboard" className="block truncate text-base font-semibold text-text">
            Claims Investigation
          </Link>
        }
        sidebar={<AppSidebar user={profile} items={items} badges={badges} />}
      >
        <FileCacheProvider userId={profile.id}>{children}</FileCacheProvider>
      </AppShell>
      {/* Phones: the top bar has no room for search, so a floating button opens the palette. */}
      <CommandTrigger
        compact
        className="fixed right-4 z-40 transition-[bottom] duration-[var(--motion-base)] lg:hidden"
        style={{ bottom: "calc(1rem + var(--safe-bottom) + var(--sticky-actions-height, 0px))" }}
      />
      <CommandPalette role={profile.role} />
      <Toaster />
    </UxProvider>
  );
}
