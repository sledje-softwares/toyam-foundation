"use client";

import { useEffect, useRef, useState } from "react";
import { applyFormatted, FORMAT_MAX_INPUT, formatNotes, type FormatOutcome } from "@/lib/report-assist";
import { Button, Kbd, toast, useShortcut } from "@/components/ui";
import { useAssist } from "./context";
import { QUIET_BTN, reportAssistFailure, type FormatAction } from "./field-format";
import { AiIcon, RichText } from "./rich-text";

/** Focus the textarea of a field of the open section (after the box closes). */
function focusFieldText(key: string | null) {
  if (!key) return;
  const el = document.querySelector<HTMLTextAreaElement>(`[data-report-field="${CSS.escape(key)}"] textarea`);
  el?.focus({ preventScroll: false });
}

/** The button that opens the box; desktop shows it as a fixed pill, phones place it in the section heading row. */
export function BoxToggleButton({ className = "" }: { className?: string }) {
  const ctx = useAssist();
  if (!ctx?.editable) return null;
  return (
    <button
      type="button"
      className={`${QUIET_BTN} ${className}`}
      aria-expanded={ctx.box.open}
      aria-controls="formatter-box"
      aria-keyshortcuts="Alt+J"
      title="Formatter box (Alt+J)"
      onClick={() => ctx.setBox((b) => ({ ...b, open: !b.open }))}
    >
      <AiIcon />
      Format text
    </button>
  );
}

/**
 * Sticky formatter box (docs/17 §B, Web UI 3): a scratch box for an idea typed before the field is chosen. Non-modal
 * panel docked bottom-right (desktop) / bottom sheet (phones). Alt+J toggles, Esc collapses and keeps the text.
 * The target is the long-text field that last had focus in the open section (select to change; "No field" =
 * plain paragraphs). Insert / Replace carry the Format id only when the target was the same when formatting (D62).
 */
export function FormatterBox({ formatAction }: { formatAction: FormatAction }) {
  const ctx = useAssist();
  const [pending, setPending] = useState(false);
  const run = useRef(0);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const open = !!ctx?.box.open;

  // Toasts sit above the open box instead of under it (the toast host adds --toast-offset to its bottom).
  const boxRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!open || !el) return;
    const root = document.documentElement;
    const set = () => root.style.setProperty("--toast-offset", `${el.offsetHeight + 8}px`);
    set();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(set);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty("--toast-offset");
    };
  }, [open]);

  const toggle = () => ctx?.setBox((b) => ({ ...b, open: !b.open }));
  useShortcut("alt+j", toggle, {
    description: "Open or close the formatter box",
    scope: "Report",
    enabled: !!ctx?.editable,
  });

  // Focus moves into the box on open and back to the last field on close.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) requestAnimationFrame(() => areaRef.current?.focus());
    if (!open && wasOpen.current) focusFieldText(ctx?.lastField ?? null);
    wasOpen.current = open;
  }, [open, ctx?.lastField]);

  if (!ctx?.editable) return null;
  const { box, setBox, bridge, lastField } = ctx;
  const fields = bridge?.longTextFields ?? [];
  const chosen = box.targetKey;
  const target = chosen === "" ? null : (chosen ?? (fields.some((f) => f.key === lastField) ? lastField : null));
  const targetField = fields.find((f) => f.key === target) ?? null;

  const format = async () => {
    const text = box.text;
    if (!text.trim() || pending) return;
    const fieldKey = targetField?.format ? targetField.key : null;
    const id = ++run.current;
    setPending(true);
    let r: FormatOutcome;
    try {
      r = await formatAction({
        case_id: ctx.caseId,
        field_key: fieldKey,
        text,
        source: "box",
      });
    } catch {
      r = {
        ok: false,
        code: "unavailable",
        message: "The writing assistant could not be reached. Check your connection and try again.",
        retryAfter: null,
        resetAt: null,
        draftId: null,
      };
    }
    if (id !== run.current) return;
    setPending(false);
    if (!r.ok) {
      reportAssistFailure(r, ctx.setFormatOff);
      return;
    }
    setBox((b) => ({
      ...b,
      result: { ...r, targetKey: fieldKey, sentText: text },
    }));
  };

  const put = (mode: "replace" | "insert") => {
    const r = box.result;
    if (!r || !bridge || !target) return;
    const before = bridge.getValue(target);
    if (before === null) return;
    const { value } = applyFormatted(before, r.text, mode, {
      text: before,
      selection: null,
    });
    const ok = bridge.apply(target, value, r.targetKey === target ? r.assistId : null, { focus: true });
    if (!ok) return;
    toast({
      kind: "success",
      message: `${mode === "replace" ? "Replaced" : "Inserted into"} “${targetField?.label ?? "the field"}”. Not saved yet.`,
      undo: { onUndo: () => bridge.apply(target, before, null) },
    });
  };

  const copy = async () => {
    if (!box.result) return;
    try {
      await navigator.clipboard.writeText(box.result.text);
      toast({ kind: "success", message: "Copied." });
    } catch {
      toast({
        kind: "error",
        message: "Could not copy. Select the text and copy it by hand.",
      });
    }
  };

  const noTarget = !target;
  const notes = box.result ? formatNotes(box.result, false) : [];

  return (
    <>
      {/* Desktop: a pill above the sticky save bar; phones get the button in the section heading row. */}
      {!open && (
        <div className="fixed right-4 bottom-[calc(5rem+var(--safe-bottom))] z-30 hidden sm:block">
          <BoxToggleButton className="shadow-md" />
        </div>
      )}
      {open && (
        <section
          ref={boxRef}
          id="formatter-box"
          aria-label="Formatter box"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setBox((b) => ({ ...b, open: false }));
            }
          }}
          className="animate-slide-up fixed inset-x-0 bottom-0 z-[60] flex max-h-[70dvh] flex-col rounded-t-xl border border-border bg-surface pb-[var(--safe-bottom)] shadow-2xl sm:inset-x-auto sm:right-4 sm:bottom-[calc(1rem+var(--safe-bottom))] sm:w-[380px] sm:rounded-xl sm:pb-0"
        >
          <header className="flex shrink-0 items-center gap-2 border-b border-border py-1.5 pr-1.5 pl-4">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold">
              <AiIcon /> Format text
            </h2>
            <span className="hidden text-xs text-text-muted sm:inline">
              <Kbd>Alt</Kbd>+<Kbd>J</Kbd>
            </span>
            <button
              type="button"
              className="ml-auto inline-flex size-11 items-center justify-center rounded-full text-text-muted hover:bg-slate-100 sm:size-8"
              aria-label="Close the formatter box (the text is kept)"
              title="Close (Esc) — the text is kept"
              onClick={() => setBox((b) => ({ ...b, open: false }))}
            >
              <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </header>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            <div>
              <label htmlFor="formatter-text" className="sr-only">
                Text to format
              </label>
              <textarea
                id="formatter-text"
                ref={areaRef}
                rows={4}
                maxLength={FORMAT_MAX_INPUT}
                value={box.text}
                readOnly={pending}
                placeholder="Type or paste notes, in any language…"
                onChange={(e) => setBox((b) => ({ ...b, text: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void format();
                  }
                }}
                className="block w-full rounded-md border border-border-input bg-surface px-3 py-2 text-base sm:text-sm"
              />
              <div className="mt-1 flex items-center justify-between gap-2 text-xs text-text-muted">
                <label className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0">For</span>
                  <select
                    value={target ?? ""}
                    onChange={(e) => setBox((b) => ({ ...b, targetKey: e.target.value }))}
                    className="h-11 min-w-0 max-w-[14rem] truncate rounded-full border border-slate-300 bg-surface px-2 text-sm sm:h-7 sm:text-xs"
                  >
                    <option value="">No field (plain paragraphs)</option>
                    {fields.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="shrink-0 tabular-nums">{box.text.length ? `${box.text.length.toLocaleString("en-IN")} / 8 000` : ""}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => void format()} disabled={!box.text.trim() || pending || !!ctx.formatOff} title={ctx.formatOff ?? "Ctrl+Enter"}>
                {pending ? "Formatting…" : "Format"}
              </Button>
              {pending && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    run.current += 1;
                    setPending(false);
                  }}
                >
                  Cancel
                </Button>
              )}
              {(box.text || box.result) && !pending && (
                <Button variant="ghost" className="ml-auto" onClick={() => setBox((b) => ({ ...b, text: "", result: null }))}>
                  Clear
                </Button>
              )}
            </div>
            {box.result && (
              <div className="animate-fade-in space-y-2 rounded-md border border-blue-200 bg-primary-soft/60 p-2.5">
                {notes.length > 0 && <p className="text-xs text-text-muted">{notes.join(" · ")}</p>}
                <p className="max-h-56 overflow-y-auto rounded bg-surface p-2 text-sm">
                  <RichText text={box.result.text} markup={box.result.markup} />
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" disabled={noTarget} onClick={() => put("insert")} aria-describedby={noTarget ? "box-no-target" : undefined}>
                    Insert into field
                  </Button>
                  <Button variant="secondary" disabled={noTarget} onClick={() => put("replace")} aria-describedby={noTarget ? "box-no-target" : undefined}>
                    Replace field
                  </Button>
                  <Button variant="ghost" onClick={() => void copy()}>
                    Copy
                  </Button>
                </div>
                {noTarget && (
                  <p id="box-no-target" className="text-xs text-text-muted">
                    Click into a text field first, or choose one above.
                  </p>
                )}
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}
