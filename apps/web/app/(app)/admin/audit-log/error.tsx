"use client";

import { ErrorState } from "@/components/ui";

export default function AuditLogError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="The audit log" reset={reset} />;
}
