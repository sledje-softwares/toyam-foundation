"use client";

import Link from "next/link";
import type { ActionGroup, ActionGroupKey } from "@/lib/next-actions";
import { useRovingFocus } from "@/components/ui";

const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

const DOT: Record<ActionGroupKey, string> = {
  approve: "bg-amber-500",
  changes: "bg-red-500",
  assign: "bg-blue-500",
  write_report: "bg-indigo-500",
  submit: "bg-green-600",
  overdue: "bg-red-500",
};

const SHOW = 5;

/**
 * "My queue": cases waiting on the signed-in office user, grouped by the next step, each row a direct link.
 * Up/Down (and Home/End) move between rows.
 */
export function MyQueue({
  groups,
  total,
  overdueRefs,
  waiting,
  failed,
}: {
  groups: ActionGroup[];
  total: number;
  overdueRefs: string[];
  waiting: { field: number; approval: number };
  failed?: boolean;
}) {
  const { ref, onKeyDown } = useRovingFocus<HTMLDivElement>({ targetSelector: "a" });
  const overdue = new Set(overdueRefs);
  const waitingParts = [
    waiting.field > 0 && `${waiting.field} in the field`,
    waiting.approval > 0 && `${waiting.approval} awaiting approval`,
  ].filter(Boolean);

  return (
    <section aria-labelledby="queue-h" className="dash-card flex flex-col">
      <div className="flex items-baseline justify-between gap-2 px-5 pt-5">
        <h2 id="queue-h" className="text-base font-semibold">
          My queue
        </h2>
        {!failed && total > 0 && (
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-text-muted">{total} to do</span>
        )}
      </div>

      <div className="flex-1 px-5 pb-4 pt-3">
        {failed ? (
          <p role="alert" className="text-sm text-danger">
            Your queue could not be loaded.
          </p>
        ) : total === 0 ? (
          <div className="rounded-xl bg-slate-50 px-4 py-10 text-center">
            <div aria-hidden="true" className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-success-soft text-success">
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M5 10.5l3.2 3L15 6.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <p className="mt-3 text-base font-medium">You&apos;re all caught up</p>
            <p className="mt-1 text-sm text-text-muted">Nothing is waiting on you right now.</p>
          </div>
        ) : (
          <div ref={ref} onKeyDown={onKeyDown} className="space-y-5">
            {groups.map((g) => (
              <div key={g.key}>
                <h3 className="mb-2 flex items-center gap-2 text-[13px] font-medium text-text-muted">
                  <span aria-hidden="true" className={`h-2 w-2 rounded-full ${DOT[g.key]}`} />
                  {g.title}
                  <span className="text-slate-400">· {g.rows.length}</span>
                </h3>
                <ul className="space-y-1.5">
                  {g.rows.slice(0, SHOW).map((r) => {
                    const late = overdue.has(r.caseRef);
                    return (
                      <li key={r.caseRef} data-roving-item>
                        <Link
                          href={r.href}
                          className="group flex min-h-12 items-center gap-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 min-[380px]:gap-3 min-[380px]:px-3.5 text-sm transition-colors hover:border-primary/40 hover:bg-primary-soft/60 focus-visible:bg-primary-soft focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-text">{r.caseRef}</span>
                            <span className="block truncate text-xs text-text-muted">Claim {r.claimNo}</span>
                            {late && <span className="mt-0.5 block text-xs font-medium text-danger min-[420px]:hidden">Overdue</span>}
                          </span>
                          {late ? (
                            <span className="hidden shrink-0 rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger min-[420px]:inline">Overdue</span>
                          ) : (
                            r.dueAt && (
                              <span className="hidden shrink-0 text-xs text-text-muted min-[420px]:inline">Due {DATE.format(new Date(r.dueAt))}</span>
                            )
                          )}
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-primary px-2.5 py-1 text-xs font-semibold min-[380px]:px-3 text-white transition-colors group-hover:bg-primary-hover">
                            {/* Smallest phones: first word only ("Open", "Fix"), so the case number never gets cut. */}
                            <span className="min-[380px]:hidden">{r.cta.split(" ")[0]}</span>
                            <span className="hidden min-[380px]:inline">{r.cta}</span>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
                {g.rows.length > SHOW && (
                  <p className="mt-1.5 text-xs text-text-muted">
                    and {g.rows.length - SHOW} more ·{" "}
                    <Link href="/cases" className="text-primary hover:underline">
                      open my cases
                    </Link>
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {!failed && waitingParts.length > 0 && (
        <p className="border-t border-slate-100 px-5 py-3 text-xs text-text-muted">
          Waiting on others: {waitingParts.join(" · ")}
        </p>
      )}
    </section>
  );
}
