import Link from "next/link";
import { ROW_CAP } from "@/lib/dashboard";
import { formatRelativeDay } from "@/lib/format";

/** Shared dashboard pieces (office and firm dashboards). */

export type Escalation = { id: string; title: string; href: string; createdAt: string; unread: boolean };

export function LoadError() {
  return (
    <p role="alert" className="mt-3 text-sm text-danger">
      Could not be loaded.
    </p>
  );
}

export function PartialNote() {
  return (
    <p role="status" className="rounded-xl border border-amber-200 bg-warning-soft px-4 py-2 text-sm text-warning">
      Some figures are partial (over {ROW_CAP.toLocaleString("en-IN")} rows).
    </p>
  );
}

export function EscalationsCard({ items, now }: { items: Escalation[] | null; now: Date }) {
  return (
    <section aria-labelledby="esc-h" className="dash-card p-5">
      <h2 id="esc-h" className="text-base font-semibold">
        Escalations
      </h2>
      {items === null ? (
        <LoadError />
      ) : items.length === 0 ? (
        <p className="mt-3 rounded-xl bg-slate-50 px-3 py-4 text-sm text-slate-400">None</p>
      ) : (
        <ul className="-mx-2 mt-3">
          {items.map((e) => (
            <li key={e.id}>
              <Link href={e.href} className="flex items-start gap-2.5 rounded-lg px-2 py-2 text-sm hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary">
                <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${e.unread ? "bg-amber-500" : "bg-slate-200"}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block ${e.unread ? "font-medium" : "text-text-muted"}`}>{e.title}</span>
                  <span className="block text-xs text-slate-400">{formatRelativeDay(e.createdAt, now)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

