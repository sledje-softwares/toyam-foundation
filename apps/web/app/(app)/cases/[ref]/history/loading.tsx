import { TableSkeleton } from "@/components/ui";

// Below the case layout (header and tabs stay).
export default function Loading() {
  return <TableSkeleton rows={6} columns={5} />;
}
