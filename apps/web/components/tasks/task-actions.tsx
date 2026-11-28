"use client";

import { useState, useTransition } from "react";
import { Button, DateTimeField, FormField, InlineAlert, SubmitButton, Textarea, TextInput, toast, useConfirm } from "@/components/ui";
import { ACTION_IDLE, ACTION_REASON_MAX, ACTION_REASON_MIN, type EditTaskValues, type TaskActionResult } from "@/lib/tasks-actions";
import { INSTRUCTIONS_MAX, LOCATION_MAX, TITLE_MAX } from "@/lib/tasks-form";
import type { OperatorChoice } from "@/lib/case-flow";
import { OperatorPicker } from "./operator-picker";

export { CompleteTaskButton } from "./complete-task-button";

type Action = (fd: FormData) => Promise<TaskActionResult>;

/**
 * Task detail actions (cancel, reassign operator, edit; mark complete is complete-task-button.tsx). Each action
 * refreshes the page in place and shows a toast with a follow-up link; a failure stays visible.
 */

function toastResult(res: TaskActionResult, failTitle: string) {
  if (res.error) toast({ kind: "error", title: failTitle, message: Object.values(res.fieldErrors)[0] ?? res.error });
  else toast({ kind: "success", message: res.message ?? "Done.", action: res.action });
}

export function CancelTaskButton({ taskId, title, action }: { taskId: string; title: string; action: Action }) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const run = async () => {
    const reason = await confirm({
      title: `Cancel “${title}”?`,
      tone: "danger",
      confirmLabel: "Cancel task",
      cancelLabel: "Keep task",
      body: "The task stops for the operator. Files captured before now can still arrive for the late-upload period. The thread shows the cancellation; the reason stays with staff.",
      reason: { label: "Reason", hint: "Staff-only note in the thread and the audit log.", minLength: ACTION_REASON_MIN, maxLength: ACTION_REASON_MAX },
    });
    if (reason === null) return;
    const fd = new FormData();
    fd.set("task_id", taskId);
    fd.set("reason", reason);
    start(async () => toastResult(await action(fd), "The task was not cancelled"));
  };
  return (
    <Button variant="ghost" onClick={run} disabled={pending} aria-busy={pending} className="min-h-11 text-danger hover:bg-danger-soft sm:min-h-9">
      {pending ? "Cancelling…" : "Cancel task"}
    </Button>
  );
}

export function ReassignTaskForm({ taskId, operators, action }: { taskId: string; operators: OperatorChoice[]; action: Action }) {
  const [open, setOpen] = useState(false);
  const [assignee, setAssignee] = useState("");
  const [reason, setReason] = useState("");
  const [state, setState] = useState<TaskActionResult>(ACTION_IDLE);

  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)} className="min-h-11 sm:min-h-9">
        Reassign operator…
      </Button>
    );
  }
  return (
    <form
      noValidate
      className="w-full space-y-3 rounded border border-border bg-bg p-4 transition duration-200 starting:opacity-0 motion-reduce:transition-none"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }
        if (e.key === "Escape") setOpen(false);
      }}
      action={async (fd) => {
        const res = await action(fd);
        setState(res);
        if (!res.error) {
          toastResult(res, "");
          setOpen(false);
          setAssignee("");
          setReason("");
        }
      }}
    >
      <input type="hidden" name="task_id" value={taskId} />
      <h3 className="text-sm font-semibold">Reassign to another operator</h3>
      <p className="text-xs text-text-muted">
        The new operator starts the task afresh and is notified. The current operator can still send files captured while
        holding the task, for the late-upload period.
      </p>
      {state.error && <InlineAlert tone="danger">{state.error}</InlineAlert>}
      {operators.length === 0 ? (
        <InlineAlert tone="warning">There is no other active field operator.</InlineAlert>
      ) : (
        <>
          <OperatorPicker operators={operators} value={assignee} onChange={setAssignee} legend="New operator" error={state.fieldErrors.assignee_id} />
          <FormField label="Reason" required error={state.fieldErrors.reason} hint="Staff-only note in the thread and the audit log.">
            {(p) => <Textarea {...p} name="reason" rows={3} maxLength={ACTION_REASON_MAX} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </FormField>
        </>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
        <span className="hidden text-xs text-text-muted sm:inline">Ctrl+Enter to reassign</span>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
        {operators.length > 0 && <SubmitButton pendingLabel="Reassigning…">Reassign</SubmitButton>}
      </div>
    </form>
  );
}

export function EditTaskForm({
  taskId,
  defaults,
  isRequest,
  action,
}: {
  taskId: string;
  defaults: EditTaskValues;
  isRequest: boolean;
  action: Action;
}) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<EditTaskValues>(defaults);
  const [state, setState] = useState<TaskActionResult>(ACTION_IDLE);
  const set = (k: keyof EditTaskValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const e = state.fieldErrors;

  if (!open) {
    return (
      <Button
        variant="secondary"
        className="min-h-11 sm:min-h-9"
        onClick={() => {
          setV(defaults);
          setState(ACTION_IDLE);
          setOpen(true);
        }}
      >
        Edit…
      </Button>
    );
  }
  return (
    <form
      noValidate
      className="w-full space-y-3 rounded border border-border bg-bg p-4 transition duration-200 starting:opacity-0 motion-reduce:transition-none"
      onKeyDown={(ev) => {
        if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
          ev.preventDefault();
          ev.currentTarget.requestSubmit();
        }
      }}
      action={async (fd) => {
        const res = await action(fd);
        setState(res);
        if (!res.error) {
          toastResult(res, "");
          setOpen(false);
        }
      }}
    >
      <input type="hidden" name="task_id" value={taskId} />
      <h3 className="text-sm font-semibold">Edit task</h3>
      <p className="text-xs text-text-muted">The operator is notified and the thread notes what changed.</p>
      {state.error && <InlineAlert tone="danger">{state.error}</InlineAlert>}
      <FormField label="Title" required error={e.title}>
        {(p) => <TextInput {...p} name="title" value={v.title} onChange={set("title")} maxLength={TITLE_MAX} autoComplete="off" />}
      </FormField>
      <FormField label={isRequest ? "Request" : "Instructions"} required={isRequest} error={e.instructions}>
        {(p) => <Textarea {...p} name="instructions" rows={4} value={v.instructions} onChange={set("instructions")} maxLength={INSTRUCTIONS_MAX} />}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Due (India time)" hint="dd/mm/yyyy hh:mm. Leave empty for no due time." error={e.due_at}>
          {(p) => <DateTimeField {...p} name="due_at" value={v.due_at} onValueChange={(w) => setV((cur) => ({ ...cur, due_at: w }))} />}
        </FormField>
        <FormField label="Location" error={e.location}>
          {(p) => <TextInput {...p} name="location" value={v.location} onChange={set("location")} maxLength={LOCATION_MAX} autoComplete="off" />}
        </FormField>
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
        <span className="hidden text-xs text-text-muted sm:inline">Ctrl+Enter to save</span>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
        <SubmitButton>Save changes</SubmitButton>
      </div>
    </form>
  );
}
