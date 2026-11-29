import type { Enums } from "@/lib/database.types";
import { ROLE_LABELS } from "@/lib/format";
import type { NavBadge, NavItem } from "@/lib/nav";
import { NavLinks } from "@/components/nav-links";
import { AccountMenu } from "@/components/account-menu";
import { CommandTrigger } from "@/components/command/command-palette";

function initials(name: string): string {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? (p[p.length - 1][0] ?? "") : "")).toUpperCase() || "?";
}

/**
 * Sidebar contents for the staff app: search, role navigation (counts of what waits for the user), and a compact
 * account row (avatar, name, role, one menu: My account / Sign out) pinned to the bottom. Shared by the app layout,
 * the mobile drawer and the design previews (app/dev-preview), which pass `preview` so Sign out is inert.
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
  return (
    <div className="flex min-h-full flex-col">
      <div className="mb-4 px-1">
        <CommandTrigger />
      </div>
      <NavLinks items={items} badges={badges} />

      <div className="mt-auto pt-6">
        <AccountMenu name={user.full_name} role={ROLE_LABELS[user.role]} initials={initials(user.full_name)} preview={preview} />
      </div>
    </div>
  );
}
