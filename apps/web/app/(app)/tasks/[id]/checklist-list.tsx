"use client";

import { useState, useTransition } from "react";
import { Badge, Button, Checkbox, FormField, InlineAlert, ModalDialog, Select, StatusBadge, SubmitButton, Textarea, toast, useConfirm } from "@/components/ui";
import { ACTION_IDLE, type TaskActionResult } from "@/lib/tasks-actions";
import { ITEM_DESC_MAX, atItemLimit, originLabel, removeBlockReason, type SourceItem } from "@/lib/task-checklist";
import { itemDone, plural } from "@/lib/tasks";
import { addTaskItemAction, removeTaskItemAction, updateTaskItemAction } from "./actions";

export type ChecklistRow = {
  id: string;
  position: number;
  description: string;
  category_id: string | null;
  category_name: string | null;
  is_mandatory: boolean;
  status: string;
  evidence_count: number;
  origin: string;
  added_by_name: string | null;
  note: string | null;
};

type Category = { value: string; label: string };
type Editing = { mode: "add" } | { mode: "edit"; row: ChecklistRow };

function toastResult(res: TaskActionResult, failTitle: string) {
  if (res.error) toast({ kind: "error", title: failTitle, message: Object.values(res.fieldErrors)[0] ?? res.error });
  else toast({ kind: "success", message: res.message ?? "Done." });
}

const CUSTOM = "";

/** Checklist items of a task. With `canEdit` (open task the user manages) each item can be edited or removed and items added. */
export function ChecklistList({
  taskId,
  rows,
  categories,
  sources,
  canEdit,
}: {
  taskId: string;
  rows: ChecklistRow[];
  categories: Category[];
  sources: SourceItem[];
  canEdit: boolean;
}) {
  const confirm = useConfirm();
  const [dialog, setDialog] = useState<Editing | null>(null);
  const [busy, start] = useTransition();

  const remove = async (r: ChecklistRow) => {
    const ok = await confirm({
      title: "Remove this checklist item?",
      body: `“${r.description}” disappears from the operator's checklist and the thread shows the change.`,
      confirmLabel: "Remove item",
      tone: "danger",
    });
    if (!ok) return;
    const fd = new FormData();
    fd.set("task_id", taskId);
    fd.set("item_id", r.id);
    start(async () => toastResult(await removeTaskItemAction(fd), "The item was not removed"));
  };

  return (
    <>
      {rows.length === 0 ? (
        <p className="text-sm text-text-muted">No checklist on this task.</p>
      ) : (
        <ol className="divide-y divide-border text-sm">
          {rows.map((i) => {
            const matched = i.status === "pending" && i.evidence_count > 0;
            const origin = originLabel(i.origin, i.added_by_name);
            const block = removeBlockReason(i);
            return (
              <li key={i.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className={itemDone(i) ? "" : "font-medium"}>
                    {i.position}. {i.description} {origin && <Badge tone={i.origin === "field" ? "info" : "neutral"}>{origin}</Badge>}
                  </p>
                  <p className="text-xs text-text-muted">
                    {[i.is_mandatory ? "Required" : "Optional", i.category_name].filter(Boolean).join(" · ")}
                    {i.note ? ` · Note: ${i.note}` : ""}
                  </p>
                </div>
                <span className="flex items-center gap-2">
                  {matched ? <Badge tone="success">Matched</Badge> : <StatusBadge kind="checklist_status" value={i.status} />}
                  {i.evidence_count > 0 && <span className="text-xs text-text-muted">{plural(i.evidence_count, "file")}</span>}
                </span>
                {canEdit && (
                  <span className="flex w-full items-center gap-1">
                    <Button variant="ghost" className="min-h-11 sm:min-h-8" disabled={busy} onClick={() => setDialog({ mode: "edit", row: i })}>
                      Edit
                    </Button>
                    <span title={block ?? undefined}>
                      <Button
                        variant="ghost"
                        className="min-h-11 text-danger hover:bg-danger-soft sm:min-h-8"
                        disabled={busy || block !== null}
                        aria-label={block ? `Remove (not possible): ${block}` : `Remove item ${i.position}`}
                        onClick={() => remove(i)}
                      >
                        Remove
                      </Button>
                    </span>
                    {block && <span className="text-xs text-text-muted">{block}</span>}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {canEdit && (
        <div className="mt-3">
          {atItemLimit(rows.length) ? (
            <p className="text-xs text-text-muted">This task has the most items it can have.</p>
          ) : (
            <Button variant="secondary" className="min-h-11 sm:min-h-9" onClick={() => setDialog({ mode: "add" })}>
              Add item…
            </Button>
          )}
        </div>
      )}
      {dialog && (
        <ItemDialog
          key={dialog.mode === "edit" ? dialog.row.id : "add"}
          taskId={taskId}
          editing={dialog}
          categories={categories}
          sources={sources}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function ItemDialog({
  taskId,
  editing,
  categories,
  sources,
  onClose,
}: {
  taskId: string;
  editing: Editing;
  categories: Category[];
  sources: SourceItem[];
  onClose: () => void;
}) {
  const row = editing.mode === "edit" ? editing.row : null;
  const [source, setSource] = useState(CUSTOM);
  const [description, setDescription] = useState(row?.description ?? "");
  const [category, setCategory] = useState(row?.category_id ?? "");
  const [mandatory, setMandatory] = useState(row?.is_mandatory ?? true);
  const [state, setState] = useState<TaskActionResult>(ACTION_IDLE);

  const pick = (id: string) => {
    setSource(id);
    const s = sources.find((x) => x.id === id);
    if (s) {
      setDescription(s.description);
      setCategory(s.category_id ?? "");
      setMandatory(s.is_mandatory);
    }
  };
  const e = state.fieldErrors;
  const sourceOptions = sources.map((s) => ({ value: s.id, label: `${s.is_extra ? "Extra: " : ""}${s.description}` }));

  return (
    <ModalDialog open onClose={onClose} title={row ? "Edit checklist item" : "Add checklist item"} description="The operator sees the change in the thread.">
      <form
        noValidate
        data-enter-nav
        className="space-y-3"
        action={async (fd) => {
          const res = await (row ? updateTaskItemAction : addTaskItemAction)(fd);
          setState(res);
          if (!res.error) {
            toastResult(res, "");
            onClose();
          }
        }}
      >
        <input type="hidden" name="task_id" value={taskId} />
        {row && <input type="hidden" name="item_id" value={row.id} />}
        {state.error && <InlineAlert tone="danger">{state.error}</InlineAlert>}
        {!row && sources.length > 0 && (
          <FormField label="Item" hint="Pick one from the checklist, or write a custom item.">
            {(p) => (
              <Select {...p} name="source_item_id" value={source} onChange={(ev) => pick(ev.target.value)} options={sourceOptions} placeholder="Custom item" />
            )}
          </FormField>
        )}
        <FormField label="Description" required error={e.description}>
          {(p) => (
            <Textarea {...p} name="description" rows={3} maxLength={ITEM_DESC_MAX} value={description} onChange={(ev) => setDescription(ev.target.value)} />
          )}
        </FormField>
        <FormField label="Evidence category" error={e.category_id} hint="Files of this category tick the item.">
          {(p) => <Select {...p} name="category_id" value={category} onChange={(ev) => setCategory(ev.target.value)} options={categories} placeholder="None" />}
        </FormField>
        <Checkbox label="Required" name="is_mandatory" checked={mandatory} onChange={(ev) => setMandatory(ev.target.checked)} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <SubmitButton pendingLabel={row ? "Saving…" : "Adding…"}>{row ? "Save item" : "Add item"}</SubmitButton>
        </div>
      </form>
    </ModalDialog>
  );
}
