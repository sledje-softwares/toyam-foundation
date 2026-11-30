"use client";

import { useEffect, useId, useRef, useState } from "react";
import { FIELD_PREFIX } from "@/lib/reports";
import { findingForField, SOURCE_LABEL, type CrosscheckFinding } from "@/lib/report-workspace";
import { toast } from "@/components/ui";
import { gotoSection } from "../goto";
import { badgeText, canUseValue, findingHeadline, findingValueText, visibleFindingForField } from "./model";
import { useReportChecks } from "./provider";

/** Sets a text input / textarea the way typing would, so dirty tracking and the unsaved guard see it. */
function setFieldValue(key: string, value: string): boolean {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${CSS.escape(FIELD_PREFIX + key)}"]`);
  if (!el || el.disabled || el.readOnly || (el instanceof HTMLInputElement && el.type !== "text")) return false;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
  return true;
}

function Panel({ finding, fieldKey, onClose }: { finding: CrosscheckFinding; fieldKey: string; onClose: () => void }) {
  const checks = useReportChecks()!;
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const noteId = useId();
  const canAck = checks.editable && finding.status !== "acknowledged" && finding.values.length >= 2;
  const open = finding.status !== "acknowledged";

  const placeValue = (key: string, value: string) => {
    if (setFieldValue(key, value)) {
      toast("Value placed in the field. Save the section to keep it.", "success");
      onClose();
      return;
    }
    const section = checks.sectionOfField[key];
    if (!section) return;
    gotoSection(section, { field: key });
    setTimeout(() => {
      if (setFieldValue(key, value)) toast("Value placed in the field. Save the section to keep it.", "success");
      else toast("Open the field first, then try again.", "error");
    }, 250);
    onClose();
  };

  async function submit() {
    setBusy(true);
    setErr(null);
    const m = await checks.acknowledge(finding, note);
    setBusy(false);
    if (m) setErr(m);
    else onClose();
  }

  return (
    <div
      role="dialog"
      aria-label="Fact check"
      className="fixed inset-x-3 bottom-3 z-40 max-h-[75vh] overflow-y-auto rounded-xl border border-border bg-surface p-4 text-sm shadow-lg sm:absolute sm:inset-x-auto sm:bottom-auto sm:left-0 sm:top-full sm:mt-1 sm:w-[24rem] sm:max-w-[calc(100vw-2rem)]"
    >
      <p className="font-medium text-text">{findingHeadline(finding)}</p>
      {finding.decided_by === "model" && finding.status !== "acknowledged" && (
        <p className="mt-0.5 text-xs text-text-muted">The names were compared by AI. It can be wrong: you decide.</p>
      )}
      <ul className="mt-3 space-y-2">
        {finding.values.map((v, i) => {
          const sameField = v.source === "report" && v.field_key === fieldKey;
          const lbl = v.field_key !== fieldKey ? checks.labelOfField[v.field_key] : null;
          const text = findingValueText(finding.kind, v.value);
          return (
            <li key={`${v.source}-${v.field_key}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="min-w-0">
                <div className="text-xs font-medium uppercase tracking-wide text-text-muted">
                  {SOURCE_LABEL[v.source]}
                  {lbl ? ` · ${lbl}` : ""}
                </div>
                <div className="break-words text-text">{text || <em className="text-text-muted">empty</em>}</div>
              </div>
              {open && checks.editable && !sameField && v.source !== "report" && v.value && canUseValue(finding.kind) && (
                <button type="button" className="min-h-11 text-sm font-medium text-primary hover:underline sm:min-h-8" onClick={() => placeValue(fieldKey, v.value)}>
                  Use this value
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {canAck && !asking && (
        <button type="button" className="mt-3 min-h-11 text-sm font-medium text-primary hover:underline sm:min-h-8" onClick={() => setAsking(true)}>
          Values are fine
        </button>
      )}
      {canAck && asking && (
        <div className="mt-3 space-y-2">
          <label htmlFor={noteId} className="block text-xs font-medium text-text-muted">
            Why are they fine? (kept in the record)
          </label>
          <textarea
            id={noteId}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            rows={2}
            autoFocus
            className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
            placeholder="e.g. Insurer's spelling differs, same person"
          />
          {err && <p className="text-xs text-danger">{err}</p>}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || note.trim() === ""}
              onClick={() => void submit()}
              className="inline-flex min-h-11 items-center rounded-full bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 sm:min-h-9"
            >
              {busy ? "Saving…" : "Mark as fine"}
            </button>
            <button type="button" className="min-h-11 px-2 text-sm text-text-muted hover:underline sm:min-h-9" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Beside a field's label (WP5 slot `renderFieldBadge(fieldKey)`): nothing while the field agrees. A mismatch is the
 * one amber mark; "not confirmed" and "fine" stay quiet grey text. Click opens the sources and the two actions.
 */
export function FieldCrosscheckBadge({ fieldKey }: { fieldKey: string }) {
  const checks = useReportChecks();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const finding = checks ? visibleFindingForField(findingForField(checks.findings, fieldKey), fieldKey) : null;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!checks || !finding) return null;
  const mismatch = finding.status === "mismatch";
  return (
    <span ref={wrap} className="relative inline-block align-middle">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={
          mismatch
            ? "inline-flex min-h-8 items-center gap-1 rounded-full bg-warning-soft px-2.5 text-xs font-medium text-warning hover:brightness-95"
            : "inline-flex min-h-8 items-center gap-1 px-1 text-xs text-text-muted hover:underline"
        }
      >
        {mismatch && <span aria-hidden="true">!</span>}
        {badgeText(finding)}
      </button>
      {open && <Panel finding={finding} fieldKey={fieldKey} onClose={() => setOpen(false)} />}
    </span>
  );
}
