"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_SECTIONS, type NavBadge, type NavIcon, type NavItem } from "@/lib/nav";

/** 20 px outline icons (1.75 stroke), drawn inline so the nav needs no icon library. */
const ICONS: Record<NavIcon, React.ReactNode> = {
  dashboard: (
    <>
      <rect x="3.5" y="3.5" width="7" height="8" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="5" rx="1.5" />
      <rect x="13.5" y="11.5" width="7" height="9" rx="1.5" />
      <rect x="3.5" y="14.5" width="7" height="6" rx="1.5" />
    </>
  ),
  cases: (
    <>
      <path d="M3.5 7.5a2 2 0 012-2h4l2 2h7a2 2 0 012 2v8a2 2 0 01-2 2h-13a2 2 0 01-2-2z" />
    </>
  ),
  tasks: (
    <>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <path d="M3.5 6l1.2 1.2L6.8 5M3.5 12l1.2 1.2L6.8 11M3.5 18l1.2 1.2L6.8 17" />
    </>
  ),
  tracks: (
    <>
      <circle cx="6.5" cy="17.5" r="2" />
      <path d="M17.5 10.5c-1.9 0-3.5-1.5-3.5-3.4C14 4.6 17.5 3 17.5 3S21 4.6 21 7.1c0 1.9-1.6 3.4-3.5 3.4z" />
      <path d="M8.5 17.5h6a3 3 0 000-6h-5a3 3 0 010-6H12" />
    </>
  ),
  sos: (
    <>
      <path d="M12 3.5l9 16h-18z" />
      <path d="M12 10v4.5M12 17.2v.1" />
    </>
  ),
  reports: (
    <>
      <path d="M6.5 3.5h7l4 4v12a1 1 0 01-1 1h-10a1 1 0 01-1-1v-15a1 1 0 011-1z" />
      <path d="M13.5 3.5v4h4M8.5 12.5h7M8.5 16h5" />
    </>
  ),
  approvals: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 12.2l2.5 2.5 4.5-5" />
    </>
  ),
  submissions: (
    <>
      <path d="M20.5 3.5l-8 17-3-7-7-3z" />
      <path d="M20.5 3.5l-11 10" />
    </>
  ),
  intake: (
    <>
      <path d="M3.5 13.5l2.6-7.2a1.5 1.5 0 011.4-.8h9a1.5 1.5 0 011.4.8l2.6 7.2v5a1.5 1.5 0 01-1.5 1.5h-14a1.5 1.5 0 01-1.5-1.5z" />
      <path d="M3.5 13.5h4.5l1.5 2.5h5l1.5-2.5h4.5" />
    </>
  ),
  failed: (
    <>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
      <path d="M4 7l8 6 8-6" />
      <circle cx="18.5" cy="17.5" r="3.5" fill="currentColor" stroke="none" opacity="0.15" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 19.5c.6-3.3 3.2-5.5 6.5-5.5s5.9 2.2 6.5 5.5" />
      <path d="M15.5 4.8a3.5 3.5 0 010 6.4M18 14.3c2 .8 3.3 2.7 3.6 5.2" />
    </>
  ),
  insurers: (
    <>
      <path d="M12 3.5l7.5 3v5.5c0 4.4-3.1 7.6-7.5 8.5-4.4-.9-7.5-4.1-7.5-8.5V6.5z" />
      <path d="M9 12l2.2 2.2L15.5 10" />
    </>
  ),
  checklists: (
    <>
      <rect x="4.5" y="4.5" width="15" height="16" rx="2" />
      <path d="M9 3.5h6v2.5H9zM8.5 11l1.5 1.5 3-3M8.5 16h7" />
    </>
  ),
  accounts: (
    <>
      <rect x="3.5" y="6" width="17" height="12" rx="2" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M6.5 9v.01M17.5 15v.01" />
    </>
  ),
  agreements: (
    <>
      <path d="M6.5 3.5h8l3 3v14h-11z" />
      <path d="M9 9.5h6M9 12.5h6" />
      <path d="M8.5 17.5c1-1.2 1.8-1.2 2.5 0s1.6 1.2 2.6-.3" />
    </>
  ),
  audit: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
};

export function NavLinks({ items, badges = {} }: { items: NavItem[]; badges?: Partial<Record<NavBadge, number>> }) {
  const pathname = usePathname();
  const link = (i: NavItem) => {
    // "/intake" must not stay highlighted on its child "/intake/failed", which has its own item.
    const active =
      !i.href.includes("?") &&
      (pathname === i.href ||
      (pathname.startsWith(i.href + "/") && !items.some((o) => o.href !== i.href && o.href.startsWith(i.href + "/") && (pathname === o.href || pathname.startsWith(o.href + "/")))));
    const count = i.badge ? badges[i.badge] : undefined;
    return (
      <li key={i.href}>
        <Link
          href={i.href}
          aria-current={active ? "page" : undefined}
          className={`group flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors lg:min-h-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
            active ? "bg-primary-soft font-medium text-primary" : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
          }`}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className={`h-5 w-5 shrink-0 ${active ? "text-primary" : "text-slate-400 group-hover:text-slate-600"}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {ICONS[i.icon]}
          </svg>
          <span className="min-w-0 flex-1 truncate">{i.label}</span>
          {count !== undefined && count > 0 && (
            <span
              className={`ml-auto min-w-5 shrink-0 rounded-full px-1.5 text-center text-xs font-semibold tabular-nums leading-5 ${
                i.badgeTone === "danger" ? "bg-danger text-white" : active ? "bg-primary text-white" : "bg-slate-200 text-slate-700"
              }`}
            >
              {count > 99 ? "99+" : count}
              <span className="sr-only"> waiting</span>
            </span>
          )}
        </Link>
      </li>
    );
  };
  const labelled = NAV_SECTIONS.filter((s) => items.some((i) => i.group === s)).length > 1;
  return (
    <nav aria-label="Main" className="space-y-4">
      {NAV_SECTIONS.map((section) => {
        const list = items.filter((i) => i.group === section);
        if (list.length === 0) return null;
        return (
          <div key={section}>
            {/* Group labels only when there is more than one group (Admin adds the second). */}
            {labelled && <p className="mb-1 px-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">{section}</p>}
            <ul className="space-y-0.5">{list.map(link)}</ul>
          </div>
        );
      })}
    </nav>
  );
}
