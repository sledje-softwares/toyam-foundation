/** Shimmering placeholder block. <Skeleton className="h-4 w-40" />. Static under reduced motion. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`skeleton ${className}`} />;
}

/** Page title, breadcrumbs and an actions slot. */
export function HeaderSkeleton({ actions = 1 }: { actions?: number }) {
  return (
    <div className="mb-6 space-y-3">
      <Skeleton className="h-3 w-40" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-8 w-64 max-w-full" />
        <div className="flex gap-2">
          {Array.from({ length: actions }, (_, i) => (
            <Skeleton key={i} className="h-11 w-28 sm:h-9" />
          ))}
        </div>
      </div>
    </div>
  );
}

function Busy({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      {children}
      <span className="sr-only">{label}…</span>
    </div>
  );
}

/** A form: label + control pairs, two columns from md. */
export function FormSkeleton({ fields = 6, label = "Loading form" }: { fields?: number; label?: string }) {
  return (
    <Busy label={label}>
      <div className="grid max-w-3xl gap-5 md:grid-cols-2">
        {Array.from({ length: fields }, (_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-11 w-full sm:h-9" />
          </div>
        ))}
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <Skeleton className="h-11 w-24 sm:h-9" />
        <Skeleton className="h-11 w-32 sm:h-9" />
      </div>
    </Busy>
  );
}

/** A detail page: facts grid + main panel + side panel. */
export function DetailSkeleton({ label = "Loading", side = true }: { label?: string; side?: boolean }) {
  return (
    <Busy label={label}>
      <HeaderSkeleton actions={2} />
      <div className="mb-6 grid grid-cols-2 gap-4 rounded border border-border bg-surface p-4 sm:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-4 w-28 max-w-full" />
          </div>
        ))}
      </div>
      <div className={`grid gap-6 ${side ? "lg:grid-cols-[minmax(0,1fr)_22rem]" : ""}`}>
        <div className="space-y-3 rounded border border-border bg-surface p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className={`h-4 ${i % 3 === 2 ? "w-2/3" : "w-full"}`} />
          ))}
        </div>
        {side && (
          <div className="space-y-3 rounded border border-border bg-surface p-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        )}
      </div>
    </Busy>
  );
}

/** Dashboard-like: a row of tiles and two panels. */
export function TilesSkeleton({ tiles = 4, label = "Loading dashboard" }: { tiles?: number; label?: string }) {
  return (
    <Busy label={label}>
      <HeaderSkeleton actions={0} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: tiles }, (_, i) => (
          <div key={i} className="space-y-3 rounded border border-border bg-surface p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-7 w-14" />
          </div>
        ))}
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="space-y-3 rounded border border-border bg-surface p-4">
            {Array.from({ length: 5 }, (_, j) => (
              <Skeleton key={j} className="h-5 w-full" />
            ))}
          </div>
        ))}
      </div>
    </Busy>
  );
}

/** A message thread: alternating bubbles and a composer. */
export function ThreadSkeleton({ label = "Loading thread" }: { label?: string }) {
  return (
    <Busy label={label}>
      <div className="space-y-4">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className={`flex ${i % 2 ? "justify-end" : ""}`}>
            <Skeleton className={`h-16 rounded-lg ${i % 2 ? "w-2/3 sm:w-1/2" : "w-3/4 sm:w-3/5"}`} />
          </div>
        ))}
        <Skeleton className="h-24 w-full" />
      </div>
    </Busy>
  );
}
