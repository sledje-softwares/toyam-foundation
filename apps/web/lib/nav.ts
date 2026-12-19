import type { Enums } from "@/lib/database.types";

type UserRole = Enums<"user_role">;

export type NavBadge = "cases" | "reports" | "submissions" | "approvals" | "intake" | "failedMail" | "agreements";

/** Sidebar sections, in display order. */
export const NAV_SECTIONS = ["Work", "Admin"] as const;
export type NavSection = (typeof NAV_SECTIONS)[number];

export type NavIcon =
  | "dashboard"
  | "cases"
  | "tasks"
  | "tracks"
  | "sos"
  | "reports"
  | "approvals"
  | "submissions"
  | "intake"
  | "failed"
  | "users"
  | "insurers"
  | "checklists"
  | "audit"
  | "agreements"
  | "accounts";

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
const APPROVERS: UserRole[] = ["admin", "orchestrator"];

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", milestone: "M8", roles: ALL, group: "Work", icon: "dashboard" },
  // D93: money (bills, FE fees and payments, insurer transfers) is for orchestrators and admins only.
  { href: "/accounts", label: "Accounts", milestone: "D93", roles: APPROVERS, group: "Work", icon: "accounts" },
  { href: "/cases", label: "Cases", milestone: "M4", roles: ALL, group: "Work", icon: "cases", badge: "cases" },
  { href: "/tasks", label: "Tasks", milestone: "M4", roles: ALL, group: "Work", icon: "tasks" },
  { href: "/tracks", label: "FE tracks", milestone: "D89", roles: ALL, group: "Work", icon: "tracks" },
  { href: "/reports", label: "Reports", milestone: "M7", roles: ALL, group: "Work", icon: "reports", badge: "reports" },
  { href: "/reports?stage=awaiting_approval", label: "Approvals", milestone: "M7", roles: APPROVERS, group: "Work", icon: "approvals", badge: "approvals" },
  { href: "/submissions", label: "Submissions", milestone: "M8", roles: ALL, group: "Work", icon: "submissions", badge: "submissions" },
  { href: "/intake", label: "Intake review", milestone: "M3", roles: ALL, group: "Work", icon: "intake", badge: "intake" },
  { href: "/intake/failed", label: "Failed mail", milestone: "M3", roles: ALL, group: "Work", icon: "failed", badge: "failedMail", badgeTone: "danger" },
  { href: "/sos", label: "SOS", milestone: "D90", roles: ALL, group: "Work", icon: "sos" },
  // D85: admin + orchestrator review a new field executive's ID cards and joining agreement (outside /admin, whose
  // layout is admin-only). Office employees see only the "Agreement not signed" badge where tasks are assigned.
  { href: "/field-agreements", label: "FE agreements", milestone: "D85", roles: APPROVERS, group: "Admin", icon: "agreements", badge: "agreements" },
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
