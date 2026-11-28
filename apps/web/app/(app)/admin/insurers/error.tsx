"use client";

import { ErrorState } from "@/components/ui";

export default function InsurersError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="Insurers" reset={reset} />;
}
