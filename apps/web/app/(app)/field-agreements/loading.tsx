import { HeaderSkeleton, Skeleton } from "@/components/ui";

export default function Loading() {
  return (
    <div className="max-w-3xl space-y-4">
      <HeaderSkeleton actions={0} />
      <Skeleton className="h-5 w-40" />
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-16 w-full rounded-xl" />
      ))}
    </div>
  );
}
