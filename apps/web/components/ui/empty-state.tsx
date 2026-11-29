import Link from "next/link";
import { buttonClass } from "./button";

export function EmptyState({
  title,
  description,
  action,
  filtered = false,
}: {
  title: string;
  description?: string;
  action?: { label: string; href: string };
  /** True when the list is empty because of filters: offers to clear them. */
  filtered?: boolean;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-surface px-6 py-12 text-center">
      <div aria-hidden="true" className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-400">
        {filtered ? (
          <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <path d="M3 5h14M6 10h8M8.5 15h3" />
          </svg>
        ) : (
          <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
            <path d="M3 11l2-6.5h10L17 11v4.5a1 1 0 01-1 1H4a1 1 0 01-1-1z" />
            <path d="M3 11h4l1 2h4l1-2h4" />
          </svg>
        )}
      </div>
      <p className="text-base font-medium">{filtered ? "No results for these filters" : title}</p>
      {(filtered || description) && (
        <p className="mt-1 text-sm text-text-muted">{filtered ? "Change or clear the filters to see more." : description}</p>
      )}
      {action && !filtered && (
        <div className="mt-4">
          <Link href={action.href} className={buttonClass("primary")}>
            {action.label}
          </Link>
        </div>
      )}
    </div>
  );
}
