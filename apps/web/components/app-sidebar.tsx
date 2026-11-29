import Link from "next/link";
import type { Enums } from "@/lib/database.types";
import { ROLE_LABELS } from "@/lib/format";
import type { NavBadge, NavItem } from "@/lib/nav";
import { NavLinks } from "@/components/nav-links";
import { CommandTrigger } from "@/components/command/command-palette";
import { SignOutForm } from "@/components/file-cache/sign-out-form";

function initials(name: string): string {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? (p[p.length - 1][0] ?? "") : "")).toUpperCase() || "?";
}

const BTN =
  "inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary max-lg:h-10 max-lg:w-10";

const SIGN_OUT_ICON = (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 4H5.5A1.5 1.5 0 004 5.5v9A1.5 1.5 0 005.5 16H8M12.5 13.5L16 10l-3.5-3.5M16 10H8" />
  </svg>
);

/**
 * Sidebar contents for the staff app: search, sectioned role navigation with badges, and an account card
 * (name, role, My account, Sign out) pinned to the bottom. Shared by the app layout and the design previews
 * (app/dev-preview), which pass `preview` so Sign out is shown but inert (there is no session to end).
 */
export function AppSidebar({
  user,
  items,
  badges,
  preview = false,
}: {
  user: { full_name: string; role: Enums<"user_role"> };
  items: NavItem[];
  badges: Partial<Record<NavBadge, number>>;
  preview?: boolean;
}) {
  const signOutClass = `${BTN} hover:border-red-200 hover:bg-danger-soft hover:text-danger`;
  return (
    <div className="flex min-h-full flex-col">
      <div className="mb-4 px-1">
        <CommandTrigger />
      </div>
      <NavLinks items={items} badges={badges} />

      <div className="mt-auto pt-6">
        <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
          <span
            aria-hidden="true"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-blue-800 text-sm font-semibold text-white shadow-sm"
          >
            {initials(user.full_name)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-text">{user.full_name}</p>
            <span className="mt-0.5 inline-block rounded-full bg-white px-2 py-px text-[11px] font-medium text-slate-600 ring-1 ring-slate-200">
              {ROLE_LABELS[user.role]}
            </span>
          </div>
          {/* Icon buttons; the name for screen readers is aria-label, the tooltip is title. */}
          <div className="flex shrink-0 flex-col gap-1">
            <Link href="/account" aria-label="My account" title="My account" className={`${BTN} hover:border-primary/40 hover:bg-primary-soft hover:text-primary`}>
              <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <circle cx="10" cy="7" r="3" />
                <path d="M4.5 16c.6-2.6 2.8-4.3 5.5-4.3s4.9 1.7 5.5 4.3" />
              </svg>
            </Link>
            {preview ? (
              <button type="button" aria-label="Sign out" title="Sign out (preview only)" className={signOutClass}>
                {SIGN_OUT_ICON}
              </button>
            ) : (
              // Wipes the browser file cache, then signs out.
              <SignOutForm buttonClassName={signOutClass} title="Sign out">
                {SIGN_OUT_ICON}
                <span className="sr-only">Sign out</span>
              </SignOutForm>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
