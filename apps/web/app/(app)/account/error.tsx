"use client";

import { ErrorState } from "@/components/ui";

export default function AccountError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="Your account" reset={reset} />;
}
