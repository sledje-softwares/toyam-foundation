"use client";

import { useEffect, useRef, useState } from "react";
import {
  applyFormatted,
  failureText,
  FORMAT_MAX_INPUT,
  formatInput,
  formatNotes,
  type AssistFailure,
  type FormatOk,
  type FormatOutcome,
  type Selection,
} from "@/lib/report-assist";
import { Button, toast } from "@/components/ui";
import { useAssist } from "./context";
import { AiIcon, RichText } from "./rich-text";

export type FormatAction = (input: { case_id: string; field_key: string | null; text: string; source: "field" | "box" }) => Promise<FormatOutcome>;

/** A quiet pill for secondary AI actions (Format, Format text). */
export const QUIET_BTN =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-slate-200 bg-surface px-3 text-sm font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 sm:text-xs";

/** Shows a failure the way the person can act on it; switches Format off for the page when the server says so. */
export function reportAssistFailure(r: AssistFailure, setFormatOff?: (reason: string) => void) {
  if (r.code === "assist_disabled") {
    setFormatOff?.(r.message);
    toast({
      kind: "info",
      message: `${r.message} Format is not available for now.`,
    });
  } else if (r.code === "rate_limited" || r.code === "budget_exhausted") toast({ kind: "warning", message: failureText(r) });
  else toast({ kind: "error", message: failureText(r) });
}

type State =
  | { phase: "idle" }
  | { phase: "pending" }
  | {
      phase: "preview";
      r: FormatOk;
      sent: { text: string; selection: Selection | null };
      showOriginal: boolean;
    };

/**
 * Footer of a long-text field (docs/17 Web UI 1–2): `left` (badges), the character count and a quiet **Format**
 * button. While waiting the textarea is read-only; Esc or Cancel drops the answer. The result is a preview under
 * the field: Replace (primary) · Insert · Discard (Esc). Replace / Insert go through `apply` (native value + input
 * event, so dirty tracking and the unsaved guard see it), with an Undo toast.
 */
export function FieldFormat({
  fieldKey,
  label,
  canFormat,
  formatAction,
  getTextarea,
  apply,
  left,
}: {
  fieldKey: string;
  label: string;
  /** The field has the Format action (template assist_mode = format). */
  canFormat: boolean;
  formatAction: FormatAction | null;
  getTextarea: () => HTMLTextAreaElement | null;
  apply: (key: string, value: string, assistId: string | null) => void;
  left?: React.ReactNode;
}) {
  const ctx = useAssist();
  const [state, setState] = useState<State>({ phase: "idle" });
  const [len, setLen] = useState(0);
  const run = useRef(0);
  const previewRef = useRef<HTMLDivElement>(null);

  // Character count (and "has text" for the button) from the live textarea.
  useEffect(() => {
    const el = getTextarea();
    if (!el) return;
    const update = () => setLen(el.value.length);
    update();
    el.addEventListener("input", update);
    return () => el.removeEventListener("input", update);
  }, [getTextarea]);

  const cancel = () => {
    run.current += 1;
    const el = getTextarea();
    if (el) el.readOnly = false;
    setState({ phase: "idle" });
  };

  const show = canFormat && !!formatAction && !!ctx?.editable;

  const format = async () => {
    const el = getTextarea();
    if (!el || !formatAction || !ctx) return;
    const sel = el.selectionStart !== el.selectionEnd ? { start: el.selectionStart, end: el.selectionEnd } : null;
    const input = formatInput(el.value, sel);
    if (!input.text.trim()) return;
    if (input.text.length > FORMAT_MAX_INPUT) {
      toast({
        kind: "warning",
        message: `Format takes up to ${FORMAT_MAX_INPUT.toLocaleString("en-IN")} characters at a time. Select a part of the text and format that.`,
      });
      return;
    }
    const id = ++run.current;
    el.readOnly = true;
    setState({ phase: "pending" });
    let r: FormatOutcome;
    try {
      r = await formatAction({
        case_id: ctx.caseId,
        field_key: fieldKey,
        text: input.text,
        source: "field",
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
    if (id !== run.current) return; // cancelled meanwhile
    el.readOnly = false;
    if (!r.ok) {
      setState({ phase: "idle" });
      reportAssistFailure(r, ctx.setFormatOff);
      return;
    }
    setState({
      phase: "preview",
      r,
      sent: { text: el.value, selection: input.selection },
      showOriginal: false,
    });
    requestAnimationFrame(() =>
      previewRef.current?.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      }),
    );
  };

  // Esc while waiting (the textarea keeps focus) cancels; Esc in the preview discards.
  useEffect(() => {
    if (state.phase === "idle") return;
    const el = getTextarea();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
      el?.focus();
    };
    el?.addEventListener("keydown", onKey);
    const box = previewRef.current;
    box?.addEventListener("keydown", onKey);
    return () => {
      el?.removeEventListener("keydown", onKey);
      box?.removeEventListener("keydown", onKey);
    };
    // cancel only touches refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase, getTextarea]);

  const take = (mode: "replace" | "insert") => {
    if (state.phase !== "preview") return;
    const el = getTextarea();
    if (!el) return;
    const before = el.value;
    const { value, caret } = applyFormatted(before, state.r.text, mode, state.sent);
    apply(fieldKey, value, state.r.assistId);
    setState({ phase: "idle" });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
    toast({
      kind: "success",
      message: mode === "replace" ? `Replaced the text of “${label}”. Not saved yet.` : `Inserted into “${label}”. Not saved yet.`,
      undo: { onUndo: () => apply(fieldKey, before, null) },
    });
  };

  const preview = state.phase === "preview" ? state : null;
  const fieldChanged = preview ? getTextarea()?.value !== preview.sent.text : false;
  const notes = preview ? formatNotes(preview.r, fieldChanged) : [];
  const offReason = ctx?.formatOff ?? null;

  return (
    <>
      <div className="mt-1 flex min-h-6 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">{left}</div>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs tabular-nums text-text-muted" aria-hidden={state.phase === "pending"}>
            {len ? len.toLocaleString("en-IN") : ""}
          </span>
          {show && state.phase === "pending" && (
            <>
              <span role="status" className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
                <span aria-hidden="true" className="size-3 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
                Formatting…
              </span>
              <button type="button" className={QUIET_BTN} onClick={cancel} title="Esc">
                Cancel
              </button>
            </>
          )}
          {show && state.phase !== "pending" && (
            <button
              type="button"
              className={QUIET_BTN}
              disabled={!len || !!offReason}
              title={offReason ?? "Turn the text (or the selected part) into report English"}
              onClick={() => void format()}
            >
              <AiIcon />
              Format
            </button>
          )}
        </div>
      </div>
      {preview && (
        <div
          ref={previewRef}
          role="group"
          aria-label={`Formatted text for ${label}`}
          className="animate-slide-up mt-2 rounded-md border border-blue-200 bg-primary-soft/60 p-3"
        >
          <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1 font-semibold text-blue-900">
              <AiIcon className="size-3" /> Formatted
              {preview.sent.selection && " (selected part)"}
            </span>
            {notes.map((n) => (
              <span key={n} className={n.startsWith("The field") ? "font-medium text-warning" : "text-text-muted"}>
                {n}
              </span>
            ))}
            <button
              type="button"
              className="ml-auto font-medium text-primary hover:underline"
              aria-pressed={preview.showOriginal}
              onClick={() => setState({ ...preview, showOriginal: !preview.showOriginal })}
            >
              {preview.showOriginal ? "Hide original" : "Show original"}
            </button>
          </div>
          {preview.showOriginal && (
            <p className="mb-2 rounded border border-border bg-surface/70 p-2 text-sm text-text-muted">
              <span className="whitespace-pre-wrap break-words">
                {preview.sent.selection ? preview.sent.text.slice(preview.sent.selection.start, preview.sent.selection.end) : preview.sent.text}
              </span>
            </p>
          )}
          <p className="max-h-72 overflow-y-auto rounded bg-surface p-2 text-sm">
            <RichText text={preview.r.text} markup={preview.r.markup} />
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button onClick={() => take("replace")} autoFocus>
              {preview.sent.selection && !fieldChanged ? "Replace selection" : "Replace"}
            </Button>
            <Button variant="secondary" onClick={() => take("insert")}>
              Insert
            </Button>
            <Button variant="ghost" onClick={cancel} title="Esc">
              Discard
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
