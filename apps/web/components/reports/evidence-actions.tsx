"use client";

import { useState, useTransition } from "react";
import type { ActionResult } from "@/lib/reports";
import { Button, Checkbox, ModalDialog } from "@/components/ui";
import { toast } from "@/components/ui/toaster";
import { Icon, ICON_BUTTON } from "@/components/evidence/icons";

type FormAction = (fd: FormData) => Promise<ActionResult>;

/** Not relevant ⇄ relevant (evidence.relevance), with Undo on the toast. */
export function RelevanceButton({
  evidenceId,
  caseRef,
  notRelevant,
  action,
  appearance = "icon",
}: {
  evidenceId: string;
  caseRef: string;
  notRelevant: boolean;
  action: FormAction;
  /** icon: card toolbar; button: the viewer's actions. */
  appearance?: "icon" | "button";
}) {
  const [pending, start] = useTransition();
  const label = notRelevant ? "Mark relevant" : "Mark not relevant";
  const onClick = () =>
    start(async () => {
      const fd = new FormData();
      fd.set("evidence_id", evidenceId);
      fd.set("case_ref", caseRef);
      fd.set("relevance", notRelevant ? "relevant" : "not_relevant");
      const r = await action(fd);
      if (r.error) toast(r.error, "error");
      else
        toast({
          kind: "info",
          message: notRelevant ? "Marked relevant." : "Marked not relevant: moved to the folded list.",
          undo: {
            onUndo: () => {
              const back = new FormData();
              back.set("evidence_id", evidenceId);
              back.set("case_ref", caseRef);
              back.set("relevance", notRelevant ? "not_relevant" : "relevant");
              void action(back).then((u) => u.error && toast(u.error, "error"));
            },
          },
        });
    });
  if (appearance === "button") {
    return (
      <Button variant="secondary" disabled={pending} onClick={onClick}>
        <Icon name={notRelevant ? "eye" : "eyeOff"} />
        {pending ? "Saving…" : label}
      </Button>
    );
  }
  return (
    <button type="button" disabled={pending} className={ICON_BUTTON} aria-label={label} title={label} onClick={onClick}>
      <Icon name={notRelevant ? "eye" : "eyeOff"} className={pending ? "size-4 animate-pulse" : "size-4"} />
    </button>
  );
}

/** The category checkboxes; replaces the active labels with the chosen ones (set_evidence_labels → human labels). */
function LabelForm({
  evidenceId,
  caseRef,
  current,
  options,
  action,
  onDone,
}: {
  evidenceId: string;
  caseRef: string;
  current: string[];
  options: { id: string; name: string }[];
  action: FormAction;
  onDone?: () => void;
}) {
  const [pending, start] = useTransition();
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        fd.set("evidence_id", evidenceId);
        fd.set("case_ref", caseRef);
        start(async () => {
          const r = await action(fd);
          if (r.error) toast(r.error, "error");
          else {
            toast("Label changed.");
            onDone?.();
          }
        });
      }}
    >
      <div className="max-h-64 overflow-y-auto rounded border border-border p-1">
        {options.map((o) => (
          <Checkbox key={o.id} name="category_id" value={o.id} label={o.name} defaultChecked={current.includes(o.id)} className="w-full" />
        ))}
      </div>
      <p className="text-xs text-text-muted">Up to 5. Clear every box to remove the label. Your choice replaces the AI&apos;s.</p>
      <div className="flex justify-end">
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? "Saving…" : "Save label"}
        </Button>
      </div>
    </form>
  );
}

/** Card toolbar: opens the label form in a dialog (a bottom sheet on phones). */
export function LabelEditButton(props: { evidenceId: string; caseRef: string; current: string[]; options: { id: string; name: string }[]; action: FormAction; fileName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={ICON_BUTTON} aria-label="Change label" title="Change label" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="tag" />
      </button>
      <ModalDialog open={open} onClose={() => setOpen(false)} title="Change label" description={props.fileName} size="sm">
        {open && <LabelForm {...props} onDone={() => setOpen(false)} />}
      </ModalDialog>
    </>
  );
}

/** Viewer: the label form behind a disclosure. */
export function LabelEditor(props: { evidenceId: string; caseRef: string; current: string[]; options: { id: string; name: string }[]; action: FormAction }) {
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)} className="details-animated w-full text-sm">
      <summary className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded px-1 font-medium text-primary hover:underline sm:min-h-8">
        <Icon name="tag" />
        Change label
      </summary>
      <div className="mt-2">{open && <LabelForm {...props} onDone={() => setOpen(false)} />}</div>
    </details>
  );
}
