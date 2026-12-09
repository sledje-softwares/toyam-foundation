"use client";

import { useState } from "react";
import { Button, FormField, InlineAlert, SubmitButton, Textarea, toast } from "@/components/ui";
import { ACTION_IDLE, type TaskActionResult } from "@/lib/tasks-actions";
import { INTENTION_COUNTER_FROM, INTENTION_MAX } from "@/lib/task-intention";

/**
 * D84: the task's "What to look for" on /tasks/[id]: the text, and Edit in place while the task is open and the
 * user manages it. Save calls set_task_intention (the operator is told in the thread and by a notification).
 */
export function IntentionCard({
  taskId,
  intention,
  canEdit,
  action,
}: {
  taskId: string;
  intention: string | null;
  canEdit: boolean;
  action: (fd: FormData) => Promise<TaskActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(intention ?? "");
  const [state, setState] = useState<TaskActionResult>(ACTION_IDLE);

  if (!open) {
    return (
      <div>
        {intention ? (
          <p className="whitespace-pre-wrap text-sm">{intention}</p>
        ) : (
          <p className="text-sm text-text-muted">None written. The operator and the AI see only the checklist.</p>
        )}
        {canEdit && (
          <Button
            variant="secondary"
            className="mt-3 min-h-11 sm:min-h-9"
            onClick={() => {
              setValue(intention ?? "");
              setState(ACTION_IDLE);
              setOpen(true);
            }}
          >
            {intention ? "Edit" : "Add what to look for"}
          </Button>
        )}
      </div>
    );
  }
  return (
    <form
      noValidate
      className="space-y-3"
      onKeyDown={(ev) => {
        if (ev.key === "Escape") setOpen(false);
      }}
      action={async (fd) => {
        const res = await action(fd);
        setState(res);
        if (!res.error) {
          toast({ kind: "success", message: res.message ?? "Saved." });
          setOpen(false);
        }
      }}
    >
      <input type="hidden" name="task_id" value={taskId} />
      {state.error && <InlineAlert tone="danger">{state.error}</InlineAlert>}
      <FormField
        label="What to look for"
        hint="The operator sees the new text at once and is notified. Files already checked keep their AI answer."
        error={state.fieldErrors.intention}
      >
        {(p) => (
          <Textarea
            {...p}
            name="intention"
            rows={Math.min(8, Math.max(3, value.split("\n").length + 1))}
            value={value}
            maxLength={INTENTION_MAX}
            onChange={(ev) => setValue(ev.target.value)}
          />
        )}
      </FormField>
      {value.length >= INTENTION_COUNTER_FROM && (
        <p className="text-right text-xs text-text-muted" aria-live="polite">
          {value.length} / {INTENTION_MAX}
        </p>
      )}
      <div className="flex gap-2">
        <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
