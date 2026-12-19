import Link from "next/link";
import { casesLink, BUCKETS, BUCKET_TO_CASES_DUE, formatDuration, type StageStat } from "@/lib/dashboard";
import type { Attention, BarRow, FirmDashboardData } from "@/lib/firm-dashboard";
import { STATUS_MAPS } from "@/components/ui";
import { formatRelativeDay } from "@/lib/format";
import { MyQueue } from "./my-queue";
import { EscalationsCard, LoadError, PartialNote, type Escalation } from "./common";

export type { Escalation };
import { StageStrip } from "./office-dashboard";
import { MoneyBand } from "@/components/accounts/money-ui";
import type { MoneyBand as MoneyBandData } from "@/lib/accounts/summary";

export type SystemHealth = { failedMail: number | null; stuckRetries: number; lastEmailAt: string | null; activeUsers: { staff: number; field: number } };

/**
 * Orchestrator / admin dashboard: the whole firm at a glance. Numbers first, minimal text; every figure links to the
 * filtered list behind it. Admins also get System and Setup.
 */
export function FirmDashboard({
  data,
  money,
  escalations,
  turnaround,
  system,
  now,
  failed = {},
  partial = false,
}: {
  data: FirmDashboardData;
  /** D93 Money band (orchestrator + admin); "error" = could not be loaded; omitted = not shown. */
  money?: MoneyBandData | "error";
  /** null = could not be loaded. */
  escalations: Escalation[] | null;
  /** null = could not be loaded. */
  turnaround: StageStat[] | null;
  /** Admins only. */
  system?: SystemHealth;
  now: Date;
  /** Reads that failed: the matching blocks say so instead of showing zeros. */
  failed?: { queue?: boolean; cases?: boolean; team?: boolean };
  /** A read reached the row cap, so some figures are partial. */
  partial?: boolean;
}) {
  const overdue = data.attention.find((a) => a.key === "overdue")?.count ?? 0;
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
          <span className={data.attentionTotal > 0 ? "font-medium text-text" : ""}>
            {data.attentionTotal > 0 ? `${data.attentionTotal} need attention` : "All clear"}
          </span>
          {overdue > 0 && (
            <>
              <span aria-hidden="true" className="h-1 w-1 rounded-full bg-slate-300" />
              <span className="font-medium text-danger">{overdue} overdue</span>
            </>
          )}
          <span aria-hidden="true" className="h-1 w-1 rounded-full bg-slate-300" />
          <span>{data.openCount} open</span>
        </p>
      </header>

      {money === "error" ? (
        <p role="alert" className="dash-card px-5 py-4 text-sm text-danger">
          Money figures could not be loaded.
        </p>
      ) : money ? (
        <MoneyBand band={money} linked now={now} />
      ) : null}
      {partial && <PartialNote />}
      <AttentionRow items={data.attention} />
      <StageStrip stages={data.stages} openCount={data.openCount} />

      {/* Admins: System and Setup side by side, half and half, same height. */}
      {system && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:gap-6 [&>section]:h-full">
          <SystemCard system={system} now={now} />
          <SetupCard />
        </div>
      )}

      {/* Two independent, equal-width columns: each card takes only the height its content needs. */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:gap-6">
        <div className="flex min-w-0 flex-col gap-5 lg:flex-1 lg:basis-0 lg:gap-6">
          <MyQueue groups={data.decisions} total={data.decisionsTotal} overdueRefs={data.overdueRefs} waiting={{ field: 0, approval: 0 }} failed={failed.queue} />
          <AgeingCard data={data} failed={failed.cases} />
        </div>
        <div className="flex min-w-0 flex-col gap-5 lg:flex-1 lg:basis-0 lg:gap-6">
          <TeamCard office={data.office} field={data.field} failed={failed.team} />
          <EscalationsCard items={escalations} now={now} />
        </div>
      </div>

      <PerformanceCard stats={turnaround} />
    </div>
  );
}

const TONE: Record<Attention["tone"], { text: string; bar: string; bg: string }> = {
  danger: { text: "text-danger", bar: "bg-red-500", bg: "hover:border-red-200" },
  warning: { text: "text-amber-700", bar: "bg-amber-400", bg: "hover:border-amber-200" },
  info: { text: "text-blue-700", bar: "bg-blue-500", bg: "hover:border-blue-200" },
};

function AttentionRow({ items }: { items: Attention[] }) {
  return (
    <ul aria-label="Needs attention" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 lg:gap-4">
      {items.map((a, i) => {
        const n = a.count;
        const on = n !== null && n > 0;
        const t = TONE[a.tone];
        return (
          <li key={a.key} className={i === items.length - 1 ? "max-sm:col-span-2" : ""}>
            <Link
              href={a.href}
              title={a.hint}
              className={`dash-card relative flex h-full flex-col overflow-hidden px-4 py-3.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${on ? t.bg : "hover:border-slate-300"}`}
            >
              {on && <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${t.bar}`} />}
              <span className="text-[13px] font-medium text-text-muted">{a.label}</span>
              <span className={`mt-1 text-3xl font-semibold leading-none tracking-tight tabular-nums ${n === null ? "text-slate-300" : on ? t.text : "text-slate-300"}`}>
                {n === null ? "—" : n}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function initials(name: string): string {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? (p[p.length - 1][0] ?? "") : "")).toUpperCase() || "?";
}

/** People with an avatar, their name and how much is assigned to them; each row opens their list. */
function People({ rows, unit }: { rows: BarRow[]; unit: [string, string] }) {
  if (rows.length === 0) return <p className="px-2 text-sm text-slate-400">No one yet</p>;
  return (
    <ul className="space-y-0.5">
      {rows.map((r) => {
        const none = r.id === null;
        const word = r.count === 1 ? unit[0] : unit[1];
        return (
          <li key={r.id ?? "none"}>
            <Link
              href={r.href}
              className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            >
              {none ? (
                <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                    <circle cx="10" cy="7" r="3" />
                    <path d="M4.5 16c.6-2.6 2.8-4.3 5.5-4.3M14 12.5l3 3M17 12.5l-3 3" />
                  </svg>
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-slate-100 to-slate-200 text-[11px] font-semibold text-slate-600"
                >
                  {initials(r.name)}
                </span>
              )}
              <span className={`min-w-0 flex-1 truncate text-sm ${none ? "font-medium text-amber-800" : "font-medium"}`}>{r.name}</span>
              <span
                className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums ${
                  r.count === 0 ? "text-slate-400" : none ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-700"
                }`}
              >
                {r.count} {word}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function TeamCard({ office, field, failed }: { office: BarRow[]; field: BarRow[]; failed?: boolean }) {
  return (
    <section aria-labelledby="team-h" className="dash-card p-5">
      <h2 id="team-h" className="text-base font-semibold">
        Team
      </h2>
      {failed && <LoadError />}
      <p className="mb-1 mt-4 px-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Office</p>
      <div className="-mx-2">
        <People rows={office} unit={["case", "cases"]} />
      </div>
      <p className="mb-1 mt-4 px-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Field</p>
      <div className="-mx-2">
        <People rows={field} unit={["task", "tasks"]} />
      </div>
    </section>
  );
}

const CELL: Record<string, string> = {
  ontime: "text-green-700",
  today: "bg-amber-50 text-amber-800",
  "1-2": "bg-red-50 text-red-700",
  "3plus": "bg-red-100 font-semibold text-red-800",
  none: "text-slate-500",
};

function AgeingCard({ data, failed }: { data: FirmDashboardData; failed?: boolean }) {
  const short: Record<string, string> = { ontime: "On time", today: "Today", "1-2": "1–2 d late", "3plus": "3+ d late", none: "No date" };
  return (
    <section aria-labelledby="ageing-h" className="dash-card overflow-hidden">
      <h2 id="ageing-h" className="px-5 pt-5 text-base font-semibold">
        Ageing by insurer
      </h2>
      {failed ? (
        <div className="px-5 pb-5 pt-3">
          <LoadError />
        </div>
      ) : data.ageing.length === 0 ? (
        <p className="px-5 pb-5 pt-3 text-sm text-slate-400">No open cases</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-y border-slate-100 bg-slate-50/80 text-[11px] uppercase tracking-[0.06em] text-slate-500">
              <tr>
                <th scope="col" className="py-2 pl-5 pr-2 text-left font-semibold">
                  Insurer
                </th>
                {BUCKETS.map((b) => (
                  <th key={b.key} scope="col" className="whitespace-nowrap px-2 py-2 text-center font-semibold">
                    {short[b.key]}
                  </th>
                ))}
                <th scope="col" className="py-2 pl-2 pr-5 text-right font-semibold">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {data.ageing.map((r) => (
                <tr key={r.insurerId} className="border-t border-slate-100 first:border-t-0">
                  <td className="py-2 pl-5 pr-2 font-medium">{r.name}</td>
                  {BUCKETS.map((b) => (
                    <td key={b.key} className="px-1.5 py-1.5 text-center">
                      {r.counts[b.key] > 0 ? (
                        <Link
                          href={casesLink({ due: BUCKET_TO_CASES_DUE[b.key], insurer: r.insurerId })}
                          className={`inline-flex min-w-9 justify-center rounded-md px-2 py-1 tabular-nums hover:ring-1 hover:ring-slate-300 ${CELL[b.key]}`}
                        >
                          {r.counts[b.key]}
                        </Link>
                      ) : (
                        <span className="text-slate-300">·</span>
                      )}
                    </td>
                  ))}
                  <td className="py-2 pl-2 pr-5 text-right font-semibold tabular-nums">{r.total}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-slate-200 text-slate-600">
              <tr>
                <td className="py-2 pl-5 pr-2 text-xs font-semibold uppercase tracking-wide">All</td>
                {BUCKETS.map((b) => (
                  <td key={b.key} className="px-2 py-2 text-center font-semibold tabular-nums">
                    {data.ageingTotals[b.key] || <span className="text-slate-300">·</span>}
                  </td>
                ))}
                <td className="py-2 pl-2 pr-5 text-right font-semibold tabular-nums">{data.openCount}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

function PerformanceCard({ stats }: { stats: StageStat[] | null }) {
  const labels = STATUS_MAPS.case_status as Record<string, { label: string }>;
  return (
    <details className="dash-card group overflow-hidden">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-5 py-4 hover:bg-slate-50/60 [&::-webkit-details-marker]:hidden">
        <span className="text-base font-semibold">Turnaround</span>
        <span className="flex items-center gap-2 text-xs text-text-muted">
          Median · 90 days
          <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </summary>
      {stats === null ? (
        <div className="px-5 pb-5">
          <LoadError />
        </div>
      ) : stats.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-slate-400">No completed stages yet</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 px-5 pb-5 sm:grid-cols-3 lg:grid-cols-6">
          {stats.map((s) => (
            <li key={s.stage} className="rounded-xl bg-slate-50 px-3 py-2.5">
              <span className="block truncate text-xs text-text-muted">{labels[s.stage]?.label ?? s.stage}</span>
              <span className="mt-0.5 block text-lg font-semibold tabular-nums">{formatDuration(s.medianMs)}</span>
              <span className="block text-[11px] text-slate-400">{s.cases} cases</span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

const SETUP = [
  { href: "/admin/users", label: "Users" },
  { href: "/admin/insurers", label: "Insurers" },
  { href: "/admin/checklists", label: "Checklists" },
  { href: "/admin/audit-log", label: "Audit log" },
];

function SystemCard({ system, now }: { system: SystemHealth; now: Date }) {
  const lastHours = system.lastEmailAt ? (now.getTime() - Date.parse(system.lastEmailAt)) / 3_600_000 : null;
  const mailStale = lastHours === null || lastHours > 24;
  const cell = "rounded-xl bg-slate-50 px-3 py-2.5";
  return (
    <section aria-labelledby="sys-h" className="dash-card p-5">
      <h2 id="sys-h" className="text-base font-semibold">
        System
      </h2>
      <ul className="mt-3 grid grid-cols-2 gap-3">
        <li className={cell}>
          <span className="block text-xs text-text-muted">Last email in</span>
          <span className={`mt-0.5 block text-sm font-semibold ${mailStale ? "text-amber-700" : "text-text"}`}>
            {system.lastEmailAt ? formatRelativeDay(system.lastEmailAt, now) : "Never"}
          </span>
        </li>
        <li className={cell}>
          <Link href="/intake/failed" className="block">
            <span className="block text-xs text-text-muted">Failed mail</span>
            <span className={`mt-0.5 block text-lg font-semibold tabular-nums ${system.failedMail ? "text-danger" : "text-slate-300"}`}>{system.failedMail ?? "—"}</span>
          </Link>
        </li>
        <li className={cell}>
          <Link href="/intake/failed" className="block">
            <span className="block text-xs text-text-muted">Stuck retries</span>
            <span className={`mt-0.5 block text-lg font-semibold tabular-nums ${system.stuckRetries ? "text-danger" : "text-slate-300"}`}>{system.stuckRetries}</span>
          </Link>
        </li>
        <li className={cell}>
          <Link href="/admin/users" className="block">
            <span className="block text-xs text-text-muted">Active users</span>
            <span className="mt-0.5 block text-sm font-semibold tabular-nums">
              {system.activeUsers.staff} staff · {system.activeUsers.field} field
            </span>
          </Link>
        </li>
      </ul>
    </section>
  );
}

function SetupCard() {
  return (
    <section aria-labelledby="setup-h" className="dash-card p-5">
      <h2 id="setup-h" className="text-base font-semibold">
        Setup
      </h2>
      <ul className="mt-3 grid grid-cols-2 gap-2">
        {SETUP.map((s) => (
          <li key={s.href}>
            <Link
              href={s.href}
              className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-medium transition-colors hover:border-primary/40 hover:bg-primary-soft hover:text-primary"
            >
              {s.label}
              <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 text-slate-300" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6 3.5L10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
