"use client";

import { useState } from "react";
import { FormField, Textarea } from "@/components/ui";
import { checklistIntention, INTENTION_COUNTER_FROM, INTENTION_MAX } from "@/lib/task-intention";

/**
 * D84 "What to look for" on the assign form. Pre-filled from the chosen checklist's default; follows the checklist
 * while the office has not typed in it; once typed, the text stays and "Use the checklist's text" offers the default.
 * Submitted as `intention` (empty allowed).
 */
export function IntentionField({
  checklists,
  checklistId,
  initial,
  error,
  onEdit,
}: {
  checklists: ReadonlyArray<{ id: string; intention?: string | null }>;
  checklistId: string;
  /** The submitted text after a failed attempt; undefined = start from the checklist's default. */
  initial?: string;
  error?: string;
  onEdit?: () => void;
}) {
  const fromChecklist = checklistIntention(checklists, checklistId);
  const [value, setValue] = useState(initial ?? fromChecklist);
  const [typed, setTyped] = useState(initial !== undefined && initial !== fromChecklist);
  // the checklist changed: the text follows it until the office types (state adjusted during render, no effect)
  const [seen, setSeen] = useState(fromChecklist);
  if (seen !== fromChecklist) {
    setSeen(fromChecklist);
    if (!typed) setValue(fromChecklist);
  }

  const long = value.length >= INTENTION_COUNTER_FROM;
  return (
    <FormField
      label="What to look for"
      hint="Shown at the top of the task to the operator, and used by the AI to judge each photo. Adjust it for this case."
      error={error}
    >
      {(p) => (
        <div>
          <Textarea
            {...p}
            name="intention"
            value={value}
            rows={Math.min(6, Math.max(3, value.split("\n").length))}
            maxLength={INTENTION_MAX}
            placeholder="e.g. Confirm the damage matches a rear-end hit; read chassis and engine no.; note the odometer."
            onChange={(ev) => {
              setValue(ev.target.value);
              setTyped(true);
              onEdit?.();
            }}
          />
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
            {typed && fromChecklist && value.trim() !== fromChecklist ? (
              <button
                type="button"
                className="text-primary underline hover:no-underline"
                onClick={() => {
                  setValue(fromChecklist);
                  setTyped(false);
                  onEdit?.();
                }}
              >
                Use the checklist&apos;s text
              </button>
            ) : (
              <span>{fromChecklist && !typed ? "From the checklist." : ""}</span>
            )}
            {long && (
              <span aria-live="polite">
                {value.length} / {INTENTION_MAX}
              </span>
            )}
          </div>
        </div>
      )}
    </FormField>
  );
}
