import { HeaderSkeleton, TableSkeleton } from "@/components/ui";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton />
      <TableSkeleton rows={6} columns={5} />
    </>
  );
}
