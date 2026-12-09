import { Badge } from "@/components/ui";
import type { FileIntention } from "@/lib/evidence-item";
import { VERDICT_LABEL } from "@/lib/task-intention";

/**
 * D84: the AI's answer to the file's task intention, under the AI description: the verdict in words (colour never
 * alone) and the one-line note. Nothing when the file was not checked against an intention.
 */
export function IntentionAnswer({ intention }: { intention: FileIntention | null | undefined }) {
  if (!intention) return null;
  const v = VERDICT_LABEL[intention.answered];
  return (
    <div className="space-y-1">
      <Badge tone={v.tone}>{v.label}</Badge>
      {intention.note && <p className="text-sm leading-relaxed text-text">{intention.note}</p>}
    </div>
  );
}
