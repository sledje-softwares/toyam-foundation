"use client";

import { useRef, useState } from "react";
import {
  Button,
  DateField,
  DateTimeField,
  ErrorSummary,
  FormField,
  FormSkeleton,
  Kbd,
  Select,
  ShortcutKeys,
  Skeleton,
  StickyActions,
  SubmitButton,
  Textarea,
  TextInput,
  ThreadSkeleton,
  TilesSkeleton,
  toast,
  useConfirm,
  useFormValidation,
  useRovingFocus,
  useShortcut,
  useUnsavedChangesGuard,
} from "@/components/ui";

/** Demos of the UX foundation (components/ui/README-ux.md). */
export function UxDemo() {
  return (
    <div className="space-y-10">
      <ConfirmDemo />
      <EntryFormDemo />
      <RovingDemo />
      <ShortcutDemo />
      <MotionDemo />
    </div>
  );
}

function ConfirmDemo() {
  const confirm = useConfirm();
  return (
    <section className="space-y-2">
      <h3 className="text-lg font-semibold">useConfirm</h3>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={async () => toast(String(await confirm({ title: "Send the report to ICICI Lombard?", confirmLabel: "Send report" })), "info")}>
          Default
        </Button>
        <Button
          variant="secondary"
          onClick={async () =>
            toast(String(await confirm({ title: "Cancel this task?", body: "The operator is told and can no longer upload.", confirmLabel: "Cancel task", tone: "danger" })), "info")
          }
        >
          Danger
        </Button>
        <Button
          variant="secondary"
          onClick={async () => {
            const r = await confirm({ title: "Reassign case?", confirmLabel: "Reassign", tone: "warning", reason: { label: "Reason", hint: "Kept in the case history.", minLength: 3 } });
            toast(r === null ? "Cancelled" : `Reason: ${r}`, "info");
          }}
        >
          With required reason
        </Button>
      </div>
    </section>
  );
}

function EntryFormDemo() {
  const [dirty, setDirty] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  useUnsavedChangesGuard(dirty);
  const { errors, summary, summaryRef, formProps } = useFormValidation({
    rules: { claim_no: (s) => (s.trim().length >= 5 ? null : "Enter at least 5 characters.") },
  });
  return (
    <section className="max-w-3xl space-y-3">
      <h3 className="text-lg font-semibold">Data-entry form</h3>
      <p className="text-sm text-text-muted">
        <Kbd>Enter</Kbd> moves to the next field and saves on the last; <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd> saves from anywhere. Dates: type 20112026,
        use <Kbd>↑</Kbd>/<Kbd>↓</Kbd> on a segment, <Kbd>Alt</Kbd>+<Kbd>↓</Kbd> for the calendar. Errors are summarised on save; editing arms the
        unsaved-changes guard (try a link).
      </p>
      <form
        {...formProps}
        data-enter-nav
        onChange={() => setDirty(true)}
        action={async (fd) => {
          await new Promise((r) => setTimeout(r, 600));
          setDirty(false);
          toast({ message: `Saved. Date of loss = "${fd.get("loss_date")}", due = "${fd.get("due_at")}".`, action: { label: "Back to top", href: "/dev/ui" } });
        }}
        className="space-y-4 rounded border border-border bg-surface p-4"
      >
        <ErrorSummary ref={summaryRef} errors={summary} />
        <div className="grid gap-4 md:grid-cols-2">
          <FormField label="Claim number" required error={errors.claim_no}>
            {(p) => <TextInput {...p} name="claim_no" required autoComplete="off" />}
          </FormField>
          <FormField label="Date of loss" required error={errors.loss_date}>
            {(p) => <DateField {...p} name="loss_date" required max="2026-12-31" />}
          </FormField>
          <FormField label="Due (India time)" hint="Optional." error={errors.due_at}>
            {(p) => <DateTimeField {...p} name="due_at" />}
          </FormField>
          <FormField label="Claim type" required error={errors.claim_type}>
            {(p) => <Select {...p} name="claim_type" required placeholder="Choose…" options={[{ value: "od", label: "Motor OD" }, { value: "theft", label: "Theft" }]} />}
          </FormField>
        </div>
        <FormField label="Notes" hint="Enter adds a line here.">{(p) => <Textarea {...p} name="notes" rows={3} />}</FormField>
        {/* Tall spacer so the sticky bar can be seen. */}
        <div className="h-[40vh] rounded border border-dashed border-border p-3 text-sm text-text-muted">Scroll: the sticky bar shows while the Save row is below the screen.</div>
        <div ref={row} className="flex items-center justify-end gap-2 border-t border-border pt-4">
          {dirty && <span className="mr-auto text-sm text-text-muted">Unsaved changes</span>}
          <SubmitButton>Save</SubmitButton>
        </div>
        <StickyActions anchorRef={row} dirty={dirty}>
          <SubmitButton>Save</SubmitButton>
        </StickyActions>
      </form>
    </section>
  );
}

function RovingDemo() {
  const { ref, onKeyDown } = useRovingFocus<HTMLUListElement>({ onActivate: (el) => toast(`Picked ${el.textContent}`, "info") });
  const items = ["Garage visit", "Spot visit", "Hospital visit", "Insured statement"];
  return (
    <section className="space-y-2">
      <h3 className="text-lg font-semibold">useRovingFocus</h3>
      <p className="text-sm text-text-muted">Tab in, then ↑/↓, Home/End, Enter. The data table below works the same.</p>
      <ul ref={ref} onKeyDown={onKeyDown} aria-label="Visit types" className="max-w-sm divide-y divide-border rounded border border-border bg-surface">
        {items.map((i) => (
          <li key={i} data-roving-item tabIndex={0} className="min-h-11 px-3 py-2 text-sm outline-none focus-visible:bg-primary-soft">
            {i}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ShortcutDemo() {
  const [n, setN] = useState(0);
  useShortcut("g u", () => setN((x) => x + 1), { description: "Demo: count", scope: "UI gallery" });
  return (
    <section className="space-y-2">
      <h3 className="text-lg font-semibold">Shortcuts</h3>
      <p className="text-sm">
        Press <ShortcutKeys keys="g u" /> (count: {n}), <ShortcutKeys keys="?" /> for the list, <ShortcutKeys keys="/" /> for the table search.
      </p>
    </section>
  );
}

function MotionDemo() {
  const [open, setOpen] = useState(false);
  return (
    <section className="space-y-3">
      <h3 className="text-lg font-semibold">Motion and skeletons</h3>
      <Button variant="secondary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Collapse" : "Expand"}
      </Button>
      <div className="collapsible" data-open={open}>
        <div>
          <p className="mt-2 rounded border border-border bg-surface p-3 text-sm">Content in a .collapsible block (grid-rows animation).</p>
        </div>
      </div>
      <details className="details-animated rounded border border-border bg-surface p-3 text-sm">
        <summary className="cursor-pointer font-medium">details-animated</summary>
        <p className="mt-2">Slides in when opened.</p>
      </details>
      <div className="flex gap-2">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-24" />
      </div>
      <TilesSkeleton />
      <div className="grid gap-6 md:grid-cols-2">
        <FormSkeleton fields={4} />
        <ThreadSkeleton />
      </div>
    </section>
  );
}
