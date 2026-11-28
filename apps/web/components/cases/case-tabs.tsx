"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type CaseTab = { href: string; label: string; count?: number };

/** Tabs of the case layout (links, so each tab has its own URL). The first tab is the case root. */
export function CaseTabs({ tabs }: { tabs: CaseTab[] }) {
  const pathname = usePathname();
  const root = tabs[0]?.href;
  return (
    <nav aria-label="Case sections" className="no-scrollbar -mx-4 mb-6 overflow-x-auto overflow-y-hidden border-b border-slate-200 px-4 sm:mx-0 sm:px-0">
      <ul className="flex gap-1">
        {tabs.map((t) => {
          const active = t.href === root ? pathname === root : pathname === t.href || pathname.startsWith(t.href + "/");
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex min-h-11 items-center gap-2 whitespace-nowrap border-b-2 px-3 text-sm focus-visible:outline-offset-[-2px] ${
                  active ? "border-blue-600 font-semibold text-blue-700" : "border-transparent font-medium text-text-muted hover:border-slate-300 hover:text-text"
                }`}
              >
                {t.label}
                {t.count !== undefined && (
                  <span className={`rounded-full px-2 text-xs tabular-nums ${active ? "bg-primary-soft text-blue-700" : "bg-slate-100 text-text-muted"}`}>{t.count > 999 ? "999+" : t.count}</span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
