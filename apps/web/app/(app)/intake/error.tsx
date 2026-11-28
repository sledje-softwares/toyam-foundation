"use client";

import { ErrorState } from "@/components/ui";

export default function IntakeError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="Intake" reset={reset} />;
}
