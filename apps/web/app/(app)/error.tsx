"use client";

import { ErrorState } from "@/components/ui";

export default function AppError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="This page" reset={reset} />;
}
