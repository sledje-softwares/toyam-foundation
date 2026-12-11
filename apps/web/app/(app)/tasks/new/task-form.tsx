"use client";

import { useActionState, useMemo, useRef, useState } from "react";
import { formatDate } from "@/lib/format";
import { INSTRUCTIONS_MAX, LOCATION_MAX, REASON_MAX, REQUEST_MIN, TITLE_MAX, TITLE_MIN, type TaskFormValues, type TaskMode } from "@/lib/tasks-form";
import { TASK_KIND_LABELS, defaultKind, type ChecklistOption } from "@/lib/tasks";
import type { CategoryOption, ChecklistItemOption } from "@/lib/task-items";
import type { MailJobState, MailSuggestion } from "@/lib/mail-suggestions";
import { defaultOperator, suggestionReason } from "@/lib/case-flow";
import {
  ButtonLink,
  DateTimeField,
  ErrorSummary,
  FormField,
  Select,
  StickyActions,
  STATUS_MAPS,
  SubmitButton,
  Textarea,
  TextInput,
  useConfirm,
  useFormValidation,
  useUnsavedChangesGuard,
} from "@/components/ui";
import { OperatorPicker } from "@/components/tasks/operator-picker";
import { IntentionField } from "@/components/tasks/intention-field";
import { createFieldTaskAction, type TaskFormState } from "./actions";
import { ItemsEditor, useItemSelection } from "./items-editor";
import { InsurerFilesPicker } from "@/components/tasks/insurer-files-picker";
import type { InsurerFile } from "@/lib/insurer-files";
import type { CaseTask, Operator } from "./load";

const INITIAL: TaskFormState = { error: null, fieldErrors: {}, values: null };

function ErrorText({ id, error }: { id: string; error?: string }) {
  if (!error) return null;
  return (
    <p id={id} className="mt-1 text-sm text-danger">
      {error}
    </p>
  );
}

function Legend({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <legend className="text-sm font-medium">
      {children}
      {required && (
        <>
          <span aria-hidden="true" className="text-danger"> *</span>
          <span className="sr-only"> (required)</span>
        </>
      )}
    </legend>
  );
}

function parentLabel(t: CaseTask): string {
  const status = STATUS_MAPS.task_status[t.status].label;
  const when = t.completed_at ? `${status.toLowerCase()} ${formatDate(t.completed_at)}` : status.toLowerCase();
  return [t.title, `${TASK_KIND_LABELS[t.kind].label}, ${when}`, t.assignee_name].filter(Boolean).join(" — ");
}

const RADIO_CARD =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-soft has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus border-border bg-surface";

/**
 * Assign field task (4.3) or, in re-investigation mode, send a request that creates a linked task (4.4).
 * Operators are radio cards (arrow keys) with a suggested default; Enter moves field to field and Ctrl+Enter assigns.
 * Success returns to the case with a toast "Task assigned to X · View task".
 */
export function TaskForm({
  mode,
  caseId,
  caseRef,
  operators,
  checklists,
  checklistItems,
  categories,
  previous,
  defaults,
  caseDueAt,
  place = "",
  mailSuggestions = [],
  mailJob = "none",
  insurerFiles = [],
  insurerNote = null,
}: {
  mode: TaskMode;
  caseId: string;
  caseRef: string;
  operators: Operator[];
  checklists: ChecklistOption[];
  /** Standard and extra items of the offered checklists. */
  checklistItems: ChecklistItemOption[];
  /** Active evidence categories for custom items. */
  categories: CategoryOption[];
  previous: CaseTask[];
  defaults: TaskFormValues;
  caseDueAt: string | null;
  /** The case's intake values: an operator whose region is named there is suggested. */
  place?: string;
  /** D77: open AI suggestions from the insurer's mail (offered unticked in the item editor). */
  mailSuggestions?: MailSuggestion[];
  mailJob?: MailJobState;
  /** D81: the case's insurer mail images / PDFs, offered unticked; the ticked ones are shared with the operator. */
  insurerFiles?: InsurerFile[];
  insurerNote?: string | null;
}) {
  const [state, action] = useActionState(createFieldTaskAction, INITIAL);
  const v = state.values ?? defaults;
  const e = state.fieldErrors;
  const reinv = mode === "reinvestigation";
  const [assignee, setAssignee] = useState(v.assignee_id);
  const [touched, setTouched] = useState(false);
  const [location, setLocation] = useState(v.location);
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty);
  const confirm = useConfirm();
  const categoryNames = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const activeCategoryIds = useMemo(() => new Set(categories.map((c) => c.id)), [categories]);
  // A later field task on the case (one is already allotted, or a re-investigation) starts with every item unticked.
  const selection = useItemSelection(checklistItems, v.checklist_id, mailSuggestions, activeCategoryIds, reinv || defaultKind(previous) === "other");
  const standardCount = (id: string) => checklistItems.filter((i) => i.checklist_id === id && !i.is_extra).length;
  const extraCount = (id: string) => checklistItems.filter((i) => i.checklist_id === id && i.is_extra).length;
  const onChecklist = async (id: string) => {
    if (id === selection.checklistId) return;
    if (selection.edited) {
      const ok = await confirm({
        title: "Change the checklist?",
        body: "Your changes to the items (unticked, edited or extra items) are discarded. Custom items you added are kept.",
        confirmLabel: "Change checklist",
        tone: "warning",
      });
      if (!ok) return;
    }
    selection.switchTo(id);
    setDirty(true);
  };
  const operatorIds = new Set(operators.map((o) => o.id));
  const row = useRef<HTMLDivElement>(null);
  const { errors: clientErrors, summary, summaryRef, formProps } = useFormValidation({
    rules: {
      title: (s) => (s.trim().length >= TITLE_MIN ? null : `Enter a title of ${TITLE_MIN} to ${TITLE_MAX} characters.`),
      ...(reinv ? { instructions: (s: string) => (s.trim().length >= REQUEST_MIN ? null : `Describe what is needed (at least ${REQUEST_MIN} characters).`) } : {}),
    },
  });

  const placeText = `${place}\n${location}`;
  const suggested = useMemo(() => defaultOperator(operators, placeText), [operators, placeText]);
  const suggestedOp = operators.find((o) => o.id === suggested);
  const note = suggestedOp ? suggestionReason(suggestedOp, operators, placeText) : undefined;

  const onParentChange = (id: string) => {
    // Re-investigations usually go back to the operator who did the earlier visit.
    const t = previous.find((p) => p.id === id);
    if (t?.assignee_id && operatorIds.has(t.assignee_id)) setAssignee(t.assignee_id);
  };

  const opName = operators.find((o) => o.id === assignee)?.full_name;
  const submitLabel = reinv ? "Send request" : opName ? `Assign to ${opName}` : "Assign field task";

  return (
    <form
      {...formProps}
      action={action}
      data-enter-nav
      onInput={() => setDirty(true)}
      className="max-w-3xl space-y-5 pb-4"
    >
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="case_id" value={caseId} />
      {reinv && <input type="hidden" name="kind" value="re_investigation" />}
      <ErrorSummary ref={summaryRef} errors={summary} />
      {state.error && (
        <p role="alert" className="rounded border border-red-300 bg-danger-soft px-4 py-3 text-sm text-danger">
          <span className="font-medium">{reinv ? "The request was not sent. " : "The task was not assigned. "}</span>
          {state.error}
        </p>
      )}

      {reinv && previous.length > 0 && (
        <FormField label="Earlier task" hint="The task this re-investigation follows up. Its operator is chosen below." error={e.parent_task_id}>
          {(p) => (
            <Select
              {...p}
              name="parent_task_id"
              defaultValue={v.parent_task_id}
              onChange={(ev) => onParentChange(ev.target.value)}
              placeholder="Not linked to an earlier task"
              options={previous.map((t) => ({ value: t.id, label: parentLabel(t) }))}
            />
          )}
        </FormField>
      )}

      <OperatorPicker
        operators={operators}
        value={assignee}
        onChange={(id) => {
          setAssignee(id);
          setTouched(true);
        }}
        suggested={suggested}
        suggestedNote={note}
        place={placeText}
        error={e.assignee_id}
      />
      {!touched && !reinv && assignee !== suggested && suggestedOp && (
        <p className="-mt-3 text-xs text-text-muted">
          {suggestedOp.full_name} looks like a better fit now.{" "}
          <button type="button" className="text-primary underline hover:no-underline" onClick={() => setAssignee(suggested)}>
            Choose {suggestedOp.full_name}
          </button>
        </p>
      )}

      {!reinv && (
        <fieldset aria-describedby={e.kind ? "kind-err" : undefined}>
          <Legend required>Kind</Legend>
          <div className="mt-1 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {(["initial", "other"] as const).map((k) => (
              <label key={k} className={RADIO_CARD}>
                <input type="radio" name="kind" value={k} defaultChecked={v.kind === k} className="accent-primary" />
                {TASK_KIND_LABELS[k].label}
              </label>
            ))}
          </div>
          <ErrorText id="kind-err" error={e.kind} />
        </fieldset>
      )}

      <FormField label="Title" required hint="Shown to the operator in the field app." error={clientErrors.title ?? e.title}>
        {(p) => <TextInput {...p} name="title" defaultValue={v.title} maxLength={TITLE_MAX} minLength={TITLE_MIN} required autoComplete="off" className="h-11 sm:h-9" />}
      </FormField>

      {/* D84: why the visit, before its mechanics; follows the checklist chosen below until the office types in it */}
      <IntentionField
        checklists={checklists}
        checklistId={selection.checklistId}
        initial={state.values ? v.intention : undefined}
        error={e.intention}
        onEdit={() => setDirty(true)}
      />

      <FormField
        label={reinv ? "Request" : "Instructions"}
        required={reinv}
        hint={
          reinv
            ? "Posted in the case thread as a request; the operator is notified. Say exactly what is still needed."
            : "Optional. What to collect, whom to meet, anything to watch for."
        }
        error={clientErrors.instructions ?? e.instructions}
      >
        {(p) => <Textarea {...p} name="instructions" defaultValue={v.instructions} rows={reinv ? 5 : 3} maxLength={INSTRUCTIONS_MAX} required={reinv} />}
      </FormField>

      <fieldset aria-describedby={e.checklist_id ? "checklist-err" : "checklist-hint"}>
        <Legend>Checklist</Legend>
        <p id="checklist-hint" className="text-xs text-text-muted">
          {checklists.length
            ? "Choose the items for this task. They tick themselves as matching files are labelled."
            : "No checklist in use for this case type. An admin sets them up in Checklists. You can still add custom items."}
        </p>
        <div className="mt-1 grid gap-2">
          {checklists.map((c) => (
            <label key={c.id} className={RADIO_CARD}>
              <input
                type="radio"
                name="checklist_id"
                value={c.id}
                checked={selection.checklistId === c.id}
                onChange={() => void onChecklist(c.id)}
                className="accent-primary"
              />
              <span>
                {c.name}{" "}
                <span className="text-text-muted">
                  ({standardCount(c.id)} {standardCount(c.id) === 1 ? "item" : "items"}
                  {extraCount(c.id) > 0 ? `, ${extraCount(c.id)} more` : ""}
                  {c.is_default ? ", default" : ""})
                </span>
              </span>
            </label>
          ))}
          <label className={RADIO_CARD}>
            <input type="radio" name="checklist_id" value="" checked={!selection.checklistId} onChange={() => void onChecklist("")} className="accent-primary" />
            No checklist
          </label>
        </div>
        <ErrorText id="checklist-err" error={e.checklist_id} />
        <ItemsEditor selection={selection} categories={categories} categoryNames={categoryNames} errors={state.itemErrors} onChange={() => setDirty(true)} mailJob={mailJob} />
      </fieldset>

      <InsurerFilesPicker files={insurerFiles} note={insurerNote} onChange={() => setDirty(true)} />

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Due (India time)"
          hint={caseDueAt ? `Optional, dd/mm/yyyy hh:mm. The case is due ${formatDate(caseDueAt)}.` : "Optional, dd/mm/yyyy hh:mm."}
          error={e.due_at}
        >
          {(p) => <DateTimeField {...p} name="due_at" defaultValue={v.due_at} />}
        </FormField>
        <FormField label="Location" hint="Optional. Address or area of the visit." error={e.location}>
          {(p) => (
            <TextInput
              {...p}
              name="location"
              value={location}
              onChange={(ev) => setLocation(ev.target.value)}
              maxLength={LOCATION_MAX}
              autoComplete="off"
              className="h-11 sm:h-9"
            />
          )}
        </FormField>
      </div>

      <FormField
        label="Reason"
        hint="Optional. Why this field work is needed (e.g. what the insurer asked for). Stored on the task; the operator can read it."
        error={e.reason}
      >
        {(p) => <Textarea {...p} name="reason" defaultValue={v.reason} rows={2} maxLength={REASON_MAX} />}
      </FormField>

      <div ref={row} className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-end">
        <span className="hidden text-xs text-text-muted sm:mr-auto sm:inline">Ctrl+Enter to {reinv ? "send" : "assign"}</span>
        <ButtonLink href={`/cases/${encodeURIComponent(caseRef)}`} variant="secondary" className="min-h-11 sm:min-h-9">
          Cancel
        </ButtonLink>
        <SubmitButton pendingLabel={reinv ? "Sending…" : "Assigning…"}>{submitLabel}</SubmitButton>
      </div>
      <StickyActions anchorRef={row} dirty={dirty}>
        <SubmitButton pendingLabel={reinv ? "Sending…" : "Assigning…"}>{submitLabel}</SubmitButton>
      </StickyActions>
    </form>
  );
}
