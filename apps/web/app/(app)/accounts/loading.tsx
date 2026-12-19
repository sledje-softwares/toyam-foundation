import { HeaderSkeleton, Skeleton } from "@/components/ui";

export default function Loading() {
  return (
    <div role="status" className="space-y-5">
      <span className="sr-only">Loading…</span>
      <HeaderSkeleton actions={2} />
      <Skeleton className="h-32 w-full rounded-2xl" />
      <div className="grid gap-5 lg:grid-cols-2">
        <Skeleton className="h-64 w-full rounded-2xl" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    </div>
  );
}
