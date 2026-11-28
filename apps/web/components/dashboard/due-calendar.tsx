"use client";

import Link from "next/link";
import { useState } from "react";
import { STATUS_MAPS, type Tone } from "@/components/ui";
import type { CalendarDay, DueCalendar as DueCalendarData, DueCase } from "@/lib/office-dashboard";

const STATUS = STATUS_MAPS.case_status as Record<string, { label: string; tone: Tone }>;

const CHIP: Record<Tone, string> = {
  neutral: "bg-slate-100 text-slate-700",
  info: "bg-primary-soft text-blue-900",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};

/** Case status chip in the calendar's own style (kept apart from the shared Badge). */
function CaseStatusChip({ status }: { status: string }) {
  const e = STATUS[status];
  return <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${CHIP[e?.tone ?? "neutral"]}`}>{e?.label ?? status}</span>;
}
const SHORT = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

type Selection = "overdue" | string;

function dayTitle(d: CalendarDay): string {
  if (d.isToday) return "Today";
  return `${d.weekday}, ${d.day} ${d.month}`;
}

/**
 * Two-week due-date calendar for the office dashboard: a slim Overdue row, the next 14 days as a clean
 * calendar (one weekday header, dots on days with cases), and an agenda for the selected day.
 */
export function DueCalendar({ data }: { data: DueCalendarData }) {
  const firstBusy = data.days.find((d) => d.cases.length > 0)?.key;
  const [selected, setSelected] = useState<Selection>(data.overdue.length > 0 ? "overdue" : (firstBusy ?? data.days[0]?.key ?? "overdue"));

  const day = data.days.find((d) => d.key === selected);
  const agenda: DueCase[] = selected === "overdue" ? data.overdue : (day?.cases ?? []);
  const header = data.days.slice(0, 7);
  const first = data.days[0];
  const last = data.days.at(-1);
  const overdueN = data.overdue.length;

  return (
    <section aria-labelledby="due-h" className="dash-card p-5 sm:p-6">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="due-h" className="text-base font-semibold">
          Due dates
        </h2>
        {first && last && (
          <span className="text-xs text-text-muted">
            {first.day} {first.month} – {last.day} {last.month}
          </span>
        )}
      </div>

      {/* Overdue: a slim row, selectable like a day. */}
      <button
        type="button"
        onClick={() => overdueN && setSelected("overdue")}
        aria-pressed={selected === "overdue"}
        disabled={overdueN === 0}
        className={`mt-4 flex w-full items-center gap-2.5 rounded-full px-3.5 py-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
          overdueN === 0
            ? "cursor-default bg-slate-50 text-text-muted"
            : selected === "overdue"
              ? "bg-danger-soft text-danger ring-1 ring-red-300"
              : "bg-danger-soft/70 text-danger hover:bg-danger-soft"
        }`}
      >
        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${overdueN === 0 ? "bg-slate-300" : "bg-danger"}`} />
        <span className="font-semibold tabular-nums">{overdueN}</span>
        <span className="flex-1">{overdueN === 0 ? "Nothing overdue" : "Overdue"}</span>
        {overdueN > 0 && (
          <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 opacity-70" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M6 3.5L10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>

      {/* Calendar: one weekday header, then two weeks starting today. */}
      <div className="mt-5">
        <div aria-hidden="true" className="grid grid-cols-7 pb-1">
          {header.map((d) => (
            <span key={d.key} className={`text-center text-[11px] font-medium uppercase tracking-wide ${d.isWeekend ? "text-slate-300" : "text-slate-400"}`}>
              {d.weekday.slice(0, 1)}
            </span>
          ))}
        </div>
        <div role="group" aria-label="Next two weeks" className="grid grid-cols-7 gap-y-1">
          {data.days.map((d) => {
            const n = d.cases.length;
            const isSel = selected === d.key;
            const circle = isSel
              ? "bg-primary text-white shadow-sm"
              : d.isToday
                ? "text-primary font-semibold ring-1 ring-primary/40"
                : n > 0
                  ? "text-text font-semibold group-hover:bg-slate-100"
                  : `${d.isWeekend ? "text-slate-300" : "text-slate-400"} group-hover:bg-slate-50`;
            return (
              <button
                key={d.key}
                type="button"
                onClick={() => setSelected(d.key)}
                aria-pressed={isSel}
                aria-label={`${d.weekday} ${d.day} ${d.month}${d.isToday ? ", today" : ""}: ${n} ${n === 1 ? "case" : "cases"} due`}
                title={n ? d.cases.map((c) => c.ref).join(", ") : undefined}
                className="group flex flex-col items-center gap-1 rounded-lg py-1 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
              >
                <span className={`flex h-9 w-9 items-center justify-center rounded-full text-sm tabular-nums transition-colors ${circle}`}>{d.day}</span>
                <span aria-hidden="true" className="flex h-1.5 items-center gap-0.5">
                  {Array.from({ length: Math.min(n, 3) }).map((_, i) => (
                    <span key={i} className={`h-1.5 w-1.5 rounded-full ${d.soon ? "bg-amber-400" : "bg-blue-500"}`} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Agenda for the selection */}
      <div className="mt-4 rounded-xl bg-slate-50/80 p-3" aria-live="polite">
        <div className="flex items-baseline justify-between gap-2 px-1">
          <p className={`text-sm font-semibold ${selected === "overdue" ? "text-danger" : "text-text"}`}>
            {selected === "overdue" ? "Overdue" : day ? dayTitle(day) : ""}
          </p>
          <p className="text-xs text-text-muted">
            {agenda.length === 0 ? "No cases due" : `${agenda.length} ${agenda.length === 1 ? "case" : "cases"}`}
          </p>
        </div>
        {agenda.length > 0 && (
          <ul className="mt-2 space-y-1">
            {agenda.slice(0, 5).map((c) => (
              <li key={c.ref}>
                <Link
                  href={c.href}
                  className="flex items-center gap-3 rounded-lg bg-white px-3 py-2 text-sm shadow-[0_1px_2px_rgb(15_23_42/0.05)] ring-1 ring-slate-200/70 transition hover:ring-primary/40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.ref}</span>
                    <span className="block truncate text-xs">
                      {selected === "overdue" && <span className="text-danger">Was due {SHORT.format(new Date(c.dueAt))}</span>}
                      {/* Narrow phones: status as text here instead of the badge. */}
                      <span className="text-text-muted min-[400px]:hidden">
                        {selected === "overdue" ? " · " : ""}
                        {STATUS[c.status]?.label ?? c.status}
                      </span>
                    </span>
                  </span>
                  <span className="hidden shrink-0 min-[400px]:inline-flex">
                    <CaseStatusChip status={c.status} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {agenda.length > 5 && <p className="mt-2 px-1 text-xs text-text-muted">and {agenda.length - 5} more</p>}
      </div>

      {(data.later > 0 || data.none > 0) && (
        <p className="mt-3 flex flex-wrap justify-between gap-x-3 gap-y-1 px-1 text-xs text-text-muted">
          {data.later > 0 && (
            <Link href={data.links.later} className="hover:text-primary hover:underline">
              +{data.later} due after {last?.day} {last?.month}
            </Link>
          )}
          {data.none > 0 && (
            <Link href={data.links.none} className="hover:text-primary hover:underline">
              {data.none} with no due date
            </Link>
          )}
        </p>
      )}
    </section>
  );
}
