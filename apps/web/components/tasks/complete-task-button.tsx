"use client";

import { useTransition } from "react";
import { Button, toast, useConfirm, type ButtonVariant } from "@/components/ui";
import { COMPLETE_NOTE_MAX } from "@/lib/tasks-actions";
import { completeTaskAction } from "@/app/(app)/tasks/[id]/actions";

/**
 * "Mark complete" for a field task (complete_field_task): confirm (with a warning and "Complete anyway" when required
 * checklist items are missing, and an optional staff-only note), then a toast with "Open the report". The page
 * refreshes in place; the database posts the staff-only note about missing items.
 */
export function CompleteTaskButton({
  taskId,
  title,
  missing = [],
  missingCount = missing.length,
  variant = "secondary",
}: {
  taskId: string;
  title: string;
  /** Names of the required checklist items not collected yet (task page). */
  missing?: string[];
  /** Count only (case page card). */
  missingCount?: number;
  variant?: ButtonVariant;
}) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const incomplete = missingCount > 0;

  const run = async () => {
    const note = await confirm({
      title: `Mark “${title}” complete?`,
      tone: incomplete ? "warning" : "default",
      confirmLabel: incomplete ? "Complete anyway" : "Mark complete",
      body: (
        <div className="space-y-2">
          {incomplete && (
            <div className="rounded border border-amber-300 bg-warning-soft p-3 text-warning">
              <p className="font-medium">
                {missingCount} required checklist {missingCount === 1 ? "item is" : "items are"} not collected.
              </p>
              {missing.length > 0 && (
                <ul className="mt-1 list-disc pl-5">
                  {missing.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              )}
              <p className="mt-1">A staff-only note listing them is added to the thread.</p>
            </div>
          )}
          <p>
            Use this when the operator has finished but could not mark it done in the app. The operator is notified and
            files captured before now can still arrive. With no field work left, the case moves to office review.
          </p>
        </div>
      ),
      reason: { label: "Note", required: false, hint: "Optional. Staff-only note in the thread.", maxLength: COMPLETE_NOTE_MAX },
    });
    if (note === null) return;
    const fd = new FormData();
    fd.set("task_id", taskId);
    if (note) fd.set("note", note);
    start(async () => {
      const res = await completeTaskAction(fd);
      if (res.error) toast({ kind: "error", title: "The task was not marked complete", message: res.fieldErrors.note ?? res.error });
      else toast({ kind: "success", message: res.message ?? "Task completed.", action: res.action });
    });
  };

  return (
    <Button variant={variant} onClick={run} disabled={pending} aria-busy={pending} className="min-h-11 sm:min-h-9">
      {pending ? "Completing…" : "Mark complete"}
    </Button>
  );
}
