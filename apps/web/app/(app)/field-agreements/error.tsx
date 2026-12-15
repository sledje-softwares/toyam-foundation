"use client";

import { ErrorState } from "@/components/ui";

export default function FieldAgreementsError({ reset }: { error: Error; reset: () => void }) {
  return <ErrorState what="Field executive agreements" reset={reset} />;
}
