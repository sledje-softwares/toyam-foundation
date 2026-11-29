import Link from "next/link";
import { casesLink } from "@/lib/dashboard";
import type { FieldRow, OfficeDashboardData, Stage } from "@/lib/office-dashboard";
import { MyQueue } from "./my-queue";
import { DueCalendar } from "./due-calendar";
import { EscalationsCard, PartialNote, type Escalation } from "./common";

/**
 * Office employee dashboard: only the user's own work. Firm-wide figures (intake, failed mail, ageing by insurer,
 * team workload, turnaround) live on the orchestrator / admin dashboard.
 */
export function OfficeDashboard({
  data,
  queueFailed = false,
  escalations = [],
  partial = false,
}: {
  data: OfficeDashboardData;
  queueFailed?: boolean;
  /** Alerts sent to this user; the card shows only when there are any (null = could not be loaded). */
  escalations?: Escalation[] | null;
  partial?: boolean;
}) {
  const now = new Date();
  const overdue = data.due.overdue;
  const summary = [
    data.queueTotal > 0 ? `${data.queueTotal} ${data.queueTotal === 1 ? "case needs" : "cases need"} you` : "Nothing waiting on you",
    overdue > 0 && `${overdue} overdue`,
    `${data.openCount} open`,
  ].filter(Boolean) as string[];

  return (
    <div className="space-y-5 sm:space-y-6">
      <header className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm text-text-muted">{data.dateLabel}</p>
          <h1 className="mt-0.5 text-2xl font-semibold tracking-tight sm:text-[1.75rem]">
            {data.greeting}, {data.firstName}
          </h1>
        </div>
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-text-muted">
          {summary.map((s, i) => (
            <span key={s} className="flex items-center gap-2">
              {i > 0 && <span aria-hidden="true" className="h-1 w-1 rounded-full bg-slate-300" />}
              <span className={i === 1 && overdue > 0 ? "font-medium text-danger" : i === 0 && data.queueTotal > 0 ? "font-medium text-text" : ""}>
                {s}
              </span>
            </span>
          ))}
        </p>
      </header>

      {partial && <PartialNote />}
      <StageStrip stages={data.stages} openCount={data.openCount} />

      {/* grid-cols-1 + min-w-0: an implicit column would grow to the longest line and push past a phone screen. */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3 lg:items-start lg:gap-6">
        <div className="min-w-0 lg:col-span-2">
          <MyQueue groups={data.queue} total={data.queueTotal} overdueRefs={data.overdueRefs} waiting={data.waiting} failed={queueFailed} />
        </div>
        <div className="min-w-0 space-y-5 lg:space-y-6">
          <DueCalendar data={data.calendar} />
          <FieldCard rows={data.field} />
          {(escalations === null || escalations.length > 0) && <EscalationsCard items={escalations} now={now} />}
        </div>
      </div>
    </div>
  );
}

const STAGE_COLOR: Record<Stage["key"], { bar: string; dot: string }> = {
  new: { bar: "bg-slate-400", dot: "bg-slate-400" },
  field: { bar: "bg-sky-500", dot: "bg-sky-500" },
  report: { bar: "bg-blue-700", dot: "bg-blue-700" },
  approval: { bar: "bg-amber-400", dot: "bg-amber-400" },
  submitted: { bar: "bg-green-600", dot: "bg-green-600" },
};

/** Open cases as one segmented progress bar across the stages, framed by "Open" and "Submitted this month". */
export function StageStrip({ stages, openCount }: { stages: Stage[]; openCount: number }) {
  const open = stages.filter((s) => s.key !== "submitted");
  const submitted = stages.find((s) => s.key === "submitted");
  const label = "text-[11px] font-semibold uppercase tracking-[0.08em]";
  return (
    <section aria-label="My cases by stage" className="dash-card p-5 sm:p-6">
      <div className="grid grid-cols-2 gap-x-4 gap-y-5 md:grid-cols-[auto_1fr_auto] md:items-center md:gap-x-8">
        {/* Open (in progress) */}
        <Link href={casesLink()} className="group rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary md:pr-8 md:border-r md:border-slate-100">
          <span className={`${label} text-text-muted`}>Open</span>
          <span className="mt-1 block text-4xl font-semibold leading-none tracking-tight tabular-nums text-text group-hover:text-primary">{openCount}</span>
        </Link>

        {/* Submitted this month (right on desktop, beside Open on phones) */}
        {submitted && (
          <Link
            href={submitted.href}
            className="group rounded-xl text-right focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary md:order-last md:border-l md:border-slate-100 md:pl-8"
          >
            <span className={`${label} text-success`}>Submitted</span>
            <span className={`mt-1 block text-4xl font-semibold leading-none tracking-tight tabular-nums ${submitted.count === 0 ? "text-slate-300" : "text-success"}`}>
              {submitted.count}
            </span>
            <span className="mt-1.5 block text-xs text-text-muted">this month</span>
          </Link>
        )}

        {/* The bar and its legend: each stage's share of the open cases. */}
        <div className="col-span-2 min-w-0 md:col-span-1">
          <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={open.map((s) => `${s.label} ${s.count}`).join(", ")}>
            {openCount > 0 &&
              open.map((s) =>
                s.count > 0 ? (
                  <Link
                    key={s.key}
                    href={s.href}
                    title={`${s.label}: ${s.count}`}
                    tabIndex={-1}
                    aria-hidden="true"
                    className={`${STAGE_COLOR[s.key].bar} transition-opacity first:rounded-l-full last:rounded-r-full hover:opacity-80`}
                    style={{ width: `${(s.count / openCount) * 100}%` }}
                  />
                ) : null,
              )}
          </div>
          <ol className="mt-3 grid grid-cols-2 gap-1 sm:grid-cols-4">
            {open.map((s) => (
              <li key={s.key}>
                <Link
                  href={s.href}
                  title={s.hint}
                  className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                >
                  <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${STAGE_COLOR[s.key].dot}`} />
                  <span className={`text-lg font-semibold tabular-nums ${s.count === 0 ? "text-slate-300" : "text-text"}`}>{s.count}</span>
                  <span className="truncate text-[13px] text-text-muted">{s.label}</span>
                </Link>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

function initials(name: string): string {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? (p[p.length - 1][0] ?? "") : "")).toUpperCase();
}

function FieldCard({ rows }: { rows: FieldRow[] }) {
  return (
    <section aria-labelledby="field-h" className="dash-card p-5">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="field-h" className="text-base font-semibold">
          Field work
        </h2>
        <Link href="/tasks" className="text-xs font-medium text-primary hover:underline">
          All tasks
        </Link>
      </div>
      {rows.length === 0 ? (
        <p className="mt-3 rounded-xl bg-slate-50 px-3 py-4 text-sm text-text-muted">No field work open on your cases.</p>
      ) : (
        <ul className="mt-3 -mx-2">
          {rows.map((r) => (
            <li key={r.id}>
              <Link
                href={r.href}
                className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              >
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-slate-100 to-slate-200 text-xs font-semibold text-slate-600"
                >
                  {initials(r.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{r.name}</span>
                  <span className="block truncate text-xs text-text-muted">
                    {r.openTasks} open {r.openTasks === 1 ? "task" : "tasks"} · {r.caseRefs.join(", ")}
                  </span>
                </span>
                {r.overdueTasks > 0 && (
                  <span className="shrink-0 rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger">{r.overdueTasks} late</span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
