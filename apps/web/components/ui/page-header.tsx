import Link from "next/link";

export function PageHeader({
  title,
  titleHidden = false,
  description,
  breadcrumbs,
  badges,
  actions,
}: {
  title: string;
  /**
   * Keep the title for screen readers only. For pages opened from the sidebar, where the active item already names
   * the page; only the actions show.
   */
  titleHidden?: boolean;
  /** Optional one-line subtitle under the title. */
  description?: React.ReactNode;
  breadcrumbs?: { label: string; href?: string }[];
  badges?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  if (titleHidden) {
    return (
      <header className={actions ? "mb-4 flex flex-wrap items-center justify-end gap-2" : ""}>
        <h1 className="sr-only">{title}</h1>
        {actions}
      </header>
    );
  }
  return (
    <header className="mb-5 sm:mb-6">
      {breadcrumbs && breadcrumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="mb-1.5 text-[13px] text-text-muted">
          <ol className="flex flex-wrap items-center gap-1">
            {breadcrumbs.map((b, i) => (
              <li key={`${i}-${b.label}`} className="flex min-w-0 items-center gap-1">
                {i > 0 && (
                  <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-slate-300" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M6 3.5L10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
                {b.href ? (
                  <Link href={b.href} className="truncate rounded hover:text-primary hover:underline">
                    {b.label}
                  </Link>
                ) : (
                  <span aria-current="page" className="truncate font-medium text-text">
                    {b.label}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="break-words text-xl font-semibold tracking-tight sm:text-[1.6rem] sm:leading-tight">{title}</h1>
            {badges}
          </div>
          {description && <p className="mt-1 text-sm text-text-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
