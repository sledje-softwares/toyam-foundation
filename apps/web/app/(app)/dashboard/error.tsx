"use client";

import { ErrorState } from "@/components/ui";

export default function DashboardError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="The dashboard" reset={reset} />;
}
