"use client";

import type { ComponentProps } from "react";
import { FieldCrosscheckBadge } from "./crosscheck/field-badge";
import { PreDraftGaps } from "./gap-items";
import { ReportWorkspace } from "./workspace";

type Props = Omit<ComponentProps<typeof ReportWorkspace>, "renderFieldBadge" | "renderPreDraft">;

/** The workspace with the WP6 slots filled (a client component, because the slots are functions). */
export function ReportWorkspaceWithChecks(props: Props) {
  return <ReportWorkspace {...props} renderFieldBadge={(k) => <FieldCrosscheckBadge fieldKey={k} />} renderPreDraft={() => <PreDraftGaps />} />;
}
