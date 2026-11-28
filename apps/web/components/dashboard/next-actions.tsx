"use client";

import Link from "next/link";
import { useRef } from "react";
import type { ActionGroup, ActionGroupKey } from "@/lib/next-actions";
import { AnimatedNumber } from "./animated-number";

const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

const DOT: Record<ActionGroupKey, string> = {
  approve: "bg-amber-500",
  assign: "bg-blue-600",
  write_report: "bg-blue-600",
  changes: "bg-red-600",
  submit: "bg-green-600",
  overdue: "bg-red-600",
};

/**
 * "My next actions": groups of cases that need the user's action, each row with a direct link.
 * Up/Down (and Home/End) move between rows.
 */
// TODO(foundation): swap the local arrow handling for the shared roving-focus helper.
export function NextActions({ groups, total, failed }: { groups: ActionGroup[]; total: number; failed?: boolean }) {
  const root = useRef<HTMLDivElement>(null);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const links = [...(root.current?.querySelectorAll<HTMLElement>("[data-action-link]") ?? [])];
    if (!links.length) return;
    const i = links.indexOf(document.activeElement as HTMLElement);
    let next = i;
    if (e.key === "ArrowDown") next = i < 0 ? 0 : Math.min(i + 1, links.length - 1);
    else if (e.key === "ArrowUp") next = i < 0 ? links.length - 1 : Math.max(i - 1, 0);
    else if (e.key === "Home") next = 0;
    else next = links.length - 1;
    e.preventDefault();
    links[next].focus();
  };

  return (
    <section aria-labelledby="next-actions-h" className="mb-6 rounded border border-border bg-surface p-4">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 id="next-actions-h" className="text-base font-semibold">
          My next actions
        </h2>
        {!failed && total > 0 && (
          <p className="text-sm text-text-muted">
            <span className="font-semibold text-text">
              <AnimatedNumber value={total} />
            </span>{" "}
            to do
          </p>
        )}
      </div>

      {failed ? (
        <p role="alert" className="text-sm text-danger">
          Your actions could not be loaded.
        </p>
      ) : total === 0 ? (
        <div className="rounded border border-dashed border-border-input px-4 py-8 text-center">
          <p className="text-base font-medium">You&apos;re all caught up</p>
          <p className="mt-1 text-sm text-text-muted">Nothing is waiting on you. New work shows up here as cases move forward.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link href="/cases" className="rounded border border-border-input px-3 py-2 text-sm hover:border-primary">
              Browse cases
            </Link>
            <Link href="/cases/new" className="rounded bg-primary px-3 py-2 text-sm text-white hover:bg-primary-hover">
              New case
            </Link>
          </div>
        </div>
      ) : (
        <div ref={root} onKeyDown={onKeyDown} className="space-y-4">
          {groups.map((g) => (
            <div key={g.key}>
              <h3 className="mb-1 flex items-center gap-2 text-sm font-medium">
                <span aria-hidden="true" className={`h-2 w-2 rounded-full ${DOT[g.key]}`} />
                {g.title}
                <span className="rounded-full bg-slate-100 px-2 text-xs text-text-muted">
                  <AnimatedNumber value={g.rows.length} />
                </span>
              </h3>
              <ul className="divide-y divide-border rounded border border-border">
                {g.rows.slice(0, 6).map((r) => (
                  <li key={r.caseRef}>
                    <Link
                      href={r.href}
                      data-action-link
                      className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm hover:bg-primary-soft focus-visible:bg-primary-soft focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                    >
                      <span className="font-medium">{r.caseRef}</span>
                      <span className="min-w-0 flex-1 truncate text-text-muted">{r.claimNo}</span>
                      {r.dueAt && <span className="hidden text-xs text-text-muted sm:inline">Due {DATE.format(new Date(r.dueAt))}</span>}
                      <span className="shrink-0 font-medium text-primary">{r.cta} →</span>
                    </Link>
                  </li>
                ))}
              </ul>
              {g.rows.length > 6 && (
                <p className="mt-1 text-xs text-text-muted">
                  and {g.rows.length - 6} more:{" "}
                  <Link href="/cases" className="text-primary underline hover:no-underline">
                    open the case list
                  </Link>
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
