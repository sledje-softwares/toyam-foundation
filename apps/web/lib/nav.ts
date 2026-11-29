import type { Enums } from "@/lib/database.types";

type UserRole = Enums<"user_role">;

export type NavBadge = "intake" | "reports" | "failedMail";

/** Sidebar sections, in display order. */
export const NAV_SECTIONS = ["Work", "Reporting", "Intake", "Admin"] as const;
export type NavSection = (typeof NAV_SECTIONS)[number];

export type NavIcon =
  | "dashboard"
  | "cases"
  | "tasks"
  | "reports"
  | "submissions"
  | "intake"
  | "failed"
  | "users"
  | "insurers"
  | "checklists"
  | "audit";

export type NavItem = {
  href: string;
  label: string;
  milestone: string;
  roles: UserRole[];
  group: NavSection;
  icon: NavIcon;
  /** Count shown next to the label; the layout supplies the numbers (see NavLinks `badges`). */
  badge?: NavBadge;
  /** Badge colour; defaults to the primary colour. */
  badgeTone?: "danger";
};

const ALL: UserRole[] = ["admin", "orchestrator", "office"];

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", milestone: "M8", roles: ALL, group: "Work", icon: "dashboard" },
  { href: "/cases", label: "Cases", milestone: "M4", roles: ALL, group: "Work", icon: "cases" },
  { href: "/tasks", label: "Tasks", milestone: "M4", roles: ALL, group: "Work", icon: "tasks" },
  { href: "/reports", label: "Reports", milestone: "M7", roles: ALL, group: "Reporting", icon: "reports", badge: "reports" },
  { href: "/submissions", label: "Submissions", milestone: "M8", roles: ALL, group: "Reporting", icon: "submissions" },
  { href: "/intake", label: "Intake review", milestone: "M3", roles: ALL, group: "Intake", icon: "intake", badge: "intake" },
  { href: "/intake/failed", label: "Failed mail", milestone: "M3", roles: ALL, group: "Intake", icon: "failed", badge: "failedMail", badgeTone: "danger" },
  { href: "/admin/users", label: "Users", milestone: "M2", roles: ["admin"], group: "Admin", icon: "users" },
  { href: "/admin/insurers", label: "Insurers", milestone: "M2", roles: ["admin"], group: "Admin", icon: "insurers" },
  { href: "/admin/checklists", label: "Checklists", milestone: "M2", roles: ["admin"], group: "Admin", icon: "checklists" },
  { href: "/admin/audit-log", label: "Audit log", milestone: "M9", roles: ["admin"], group: "Admin", icon: "audit" },
];

export function findNavItem(href: string) {
  return NAV_ITEMS.find((i) => i.href === href);
}

/** Items a role sees in the sidebar. */
export function navItemsFor(role: UserRole): NavItem[] {
  return NAV_ITEMS.filter((i) => i.roles.includes(role));
}
