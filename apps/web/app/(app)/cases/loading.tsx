"use client";

import { usePathname } from "next/navigation";
import { DetailSkeleton, FormSkeleton, HeaderSkeleton, TableSkeleton } from "@/components/ui";

// This boundary also covers /cases/[ref] while its layout (case header) loads, so pick the shape by path.
export default function Loading() {
  const path = usePathname();
  if (path === "/cases") return <TableSkeleton rows={10} columns={9} />;
  if (path === "/cases/new")
    return (
      <>
        <HeaderSkeleton />
        <FormSkeleton label="Loading new case form" />
      </>
    );
  return <DetailSkeleton label="Loading case" side={false} />;
}
