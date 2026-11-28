import { Skeleton } from "@/components/ui";

// Below the case layout (header and tabs stay): the tab body.
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading" className="space-y-3 rounded border border-border bg-surface p-4">
      {Array.from({ length: 7 }, (_, i) => (
        <Skeleton key={i} className={`h-4 ${i % 3 === 2 ? "w-2/3" : "w-full"}`} />
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}
