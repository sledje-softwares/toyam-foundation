"use client";

import { ErrorState } from "@/components/ui";

export default function TaskError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="This task" reset={reset} />;
}
