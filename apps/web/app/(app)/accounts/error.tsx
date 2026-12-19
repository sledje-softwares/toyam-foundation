"use client";

import { ErrorState } from "@/components/ui";

export default function AccountsError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="Accounts" reset={reset} />;
}
