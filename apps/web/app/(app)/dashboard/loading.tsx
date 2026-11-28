export default function Loading() {
  const bar = "animate-pulse rounded bg-slate-200";
  return (
    <div role="status" aria-label="Loading dashboard">
      <div className={`mb-4 h-8 w-40 ${bar}`} />
      <div className="mb-6 rounded border border-border bg-surface p-4">
        <div className={`mb-3 h-5 w-36 ${bar}`} />
        {[0, 1, 2].map((i) => (
          <div key={i} className={`mb-2 h-11 w-full ${bar}`} />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="rounded border border-border bg-surface p-4">
            <div className={`h-3 w-2/3 ${bar}`} />
            <div className={`mt-3 h-8 w-12 ${bar}`} />
          </div>
        ))}
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="rounded border border-border bg-surface p-4">
            <div className={`mb-3 h-4 w-1/3 ${bar}`} />
            {[0, 1, 2, 3].map((j) => (
              <div key={j} className={`mb-2 h-4 w-full ${bar}`} />
            ))}
          </div>
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
