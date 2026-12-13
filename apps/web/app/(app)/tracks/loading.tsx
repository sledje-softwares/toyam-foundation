import { Skeleton } from "@/components/ui";

export default function Loading() {
  return (
    <div className="flex flex-col gap-4 lg:grid lg:h-[calc(100dvh-4rem)] lg:grid-cols-[320px_minmax(0,1fr)] lg:gap-6">
      <div className="space-y-3">
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
      <Skeleton className="h-[58vh] w-full rounded-xl lg:h-full" />
    </div>
  );
}
