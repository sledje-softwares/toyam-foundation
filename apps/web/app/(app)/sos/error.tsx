"use client";

import { ErrorState } from "@/components/ui";

export default function SosError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="SOS history" reset={reset} />;
}
