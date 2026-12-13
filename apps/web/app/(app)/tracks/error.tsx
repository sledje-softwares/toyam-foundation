"use client";

import { ErrorState } from "@/components/ui";

export default function TracksError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="FE tracks" reset={reset} />;
}
