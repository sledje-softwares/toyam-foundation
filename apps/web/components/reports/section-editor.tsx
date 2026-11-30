"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  asOptions,
  BOOLEAN_OPTIONS,
  comparable,
  FIELD_PREFIX,
  INITIAL_SECTION_STATE,
  normaliseValue,
  ORIGINAL_PREFIX,
  parseMulti,
  PRESENT_PREFIX,
  fieldHint,
  valueOrigin,
  type SectionState,
  type ValueOrigin,
  type WorkspaceField,
} from "@/lib/reports";
import { formatDateTime } from "@/lib/format";
import { isoLocalToDmyHm, isoToDmy } from "@/lib/date-input";
import { Button, Checkbox, DateField, DateTimeField, FormField, InlineAlert, Select, StickyActions, Textarea, TextInput, useConfirm } from "@/components/ui";
import { notify } from "./ux-local";
import { useUnsavedChangesGuard } from "./unsaved-guard";
import { ASSIST_PREFIX, saveNotice } from "@/lib/report-assist";
import type { Suggestion } from "@/lib/report-draft";
import { useAssist, useRegisterBridge } from "./assist/context";
import { FieldFormat, type FormatAction } from "./assist/field-format";
import { DictateButton } from "./voice";
import { AiUnsavedBadge } from "./assist/rich-text";
import { useDraft } from "./draft/context";
import { FieldSuggestion } from "./draft/field-suggestion";
import { readLiveValue } from "./draft/live";
import { useAiReview } from "./review/context";
import { AiReviewMarker, SectionReviewLine } from "./review/marker";
import { clearableKeys } from "@/lib/report-review";

type SaveAction = (prev: SectionState, fd: FormData) => Promise<SectionState>;

const ORIGIN_ICONS: Record<ValueOrigin["icon"], React.ReactNode> = {
  mail: (
    <>
      <rect x="2" y="3.5" width="12" height="9" rx="1.5" />
      <path d="M2.5 4.5 8 8.5l5.5-4" />
    </>
  ),
  file: (
    <>
      <path d="M4 1.75h5L12.5 5.25v9H4z" />
      <path d="M9 1.75v3.5h3.5" />
    </>
  ),
  ai: <path d="M8 1.75 9.4 6.6 14.25 8 9.4 9.4 8 14.25 6.6 9.4 1.75 8 6.6 6.6z" />,
};

/**
 * Where a value came from, as a small mark with a tooltip; nothing for values typed by office staff (docs/17).
 * The label is also given to screen readers.
 */
export function SourceMark({ f, className = "" }: { f: WorkspaceField; className?: string }) {
  const o = valueOrigin(f.source);
  if (!o) return null;
  return (
    <span title={o.tip} className={`inline-flex size-4 shrink-0 items-center justify-center ${o.icon === "ai" ? "text-warning" : "text-text-muted"} ${className}`.trim()}>
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
        {ORIGIN_ICONS[o.icon]}
      </svg>
      <span className="sr-only">{o.label}</span>
    </span>
  );
}

type ConflictMeta = { by: string | null; at: string | null };

function ConflictNote({ value, meta }: { value: string; meta?: ConflictMeta }) {
  const who = [meta?.by ? `by ${meta.by}` : "by someone else", meta?.at ? `at ${formatDateTime(meta.at)}` : null].filter(Boolean).join(" ");
  return (
    <p className="mt-1 rounded bg-warning-soft px-2 py-1 text-xs text-warning">
      Saved meanwhile {who}: {value ? <strong className="break-words">{value}</strong> : <em>cleared</em>}
    </p>
  );
}

function Control({ f, values, error, conflict, meta }: { f: WorkspaceField; values: string[]; error?: string; conflict?: string; meta?: ConflictMeta }) {
  const name = `${FIELD_PREFIX}${f.key}`;
  const value = values[0] ?? "";
  const hint = fieldHint(f) ?? undefined;

  if (f.type === "multi_choice") {
    const options = [...f.options, ...values.filter((v) => !f.options.includes(v))];
    return (
      <fieldset className="space-y-1" aria-describedby={error ? `${f.key}-err` : undefined}>
        <legend className="text-sm font-medium text-text">
          {f.label}
          {f.required && <span aria-hidden="true" className="text-danger"> *</span>}
          {f.required && <span className="sr-only"> (required)</span>}
        </legend>
        {f.help && <p className="text-xs text-text-muted">{f.help}</p>}
        <div className="flex flex-wrap gap-x-4">
          {options.map((o) => (
            <Checkbox key={o} name={name} value={o} label={o} defaultChecked={values.includes(o)} />
          ))}
        </div>
        {error && (
          <p id={`${f.key}-err`} className="text-sm text-danger">
            {error}
          </p>
        )}
        {conflict !== undefined && <ConflictNote value={conflict} meta={meta} />}
      </fieldset>
    );
  }

  return (
    <>
      <FormField label={f.label} required={f.required} hint={hint} error={error}>
        {(p) => {
          if (f.asText || f.type === "text") return <TextInput {...p} name={name} defaultValue={value} autoComplete="off" />;
          switch (f.type) {
            case "long_text":
              return <Textarea {...p} name={name} defaultValue={value} rows={3} />;
            case "number":
            case "currency":
              return <TextInput {...p} name={name} defaultValue={value} inputMode="decimal" autoComplete="off" />;
            case "date":
              return <DateField {...p} name={name} defaultValue={value} />;
            case "datetime":
              return <DateTimeField {...p} name={name} defaultValue={value} />;
            case "boolean":
              return <Select {...p} name={name} defaultValue={value} placeholder="—" options={BOOLEAN_OPTIONS.map((o) => ({ value: o, label: o }))} />;
            case "choice": {
              // A stored value outside the options stays as its own choice, so nothing is lost silently.
              const opts = value && !f.options.includes(value) ? [value, ...f.options] : f.options;
              return <Select {...p} name={name} defaultValue={value} placeholder="—" options={opts.map((o) => ({ value: o, label: o }))} />;
            }
            default:
              return <TextInput {...p} name={name} defaultValue={value} autoComplete="off" />;
          }
        }}
      </FormField>
      {conflict !== undefined && <ConflictNote value={conflict} meta={meta} />}
    </>
  );
}

/** Read view of a value (locked workspace). */
export function ValueText({ f }: { f: WorkspaceField }) {
  if (!f.value.trim()) return <span className="text-text-muted">—</span>;
  if (f.type === "multi_choice") return <>{parseMulti(f.value).join(", ")}</>;
  if (f.type === "date") return <>{isoToDmy(f.value, true)}</>;
  if (f.type === "datetime") return <>{isoLocalToDmyHm(f.value, true)}</>;
  return <span className="whitespace-pre-wrap break-words">{f.value}</span>;
}

/** The same format check the server runs (planSectionSave), for one field as typed; null = fine or unchanged. */
function checkField(f: WorkspaceField, submitted: string[], original: string): string | null {
  if (comparable(f.type, submitted) === comparable(f.type, original)) return null;
  const options = f.options.concat(f.type === "choice" && original.trim() ? [original.trim()] : []);
  return normaliseValue(f.type, submitted, asOptions(options), false).error;
}

/** Border of a box holding unreviewed AI text (set by AiReviewMarker through data-ai-review). */
const AI_TINT =
  "data-[ai-review=unreviewed]:[&_textarea]:border-amber-300 data-[ai-review=unreviewed]:[&_select]:border-amber-300 data-[ai-review=unreviewed]:[&_input[type=text]]:border-amber-300";

const FOCUSABLE = 'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';

/** Focuses a field of the open section by key (the wrapper carries data-report-field). */
export function focusField(root: ParentNode, key: string): boolean {
  const el = root.querySelector<HTMLElement>(`[data-report-field="${CSS.escape(key)}"]`)?.querySelector<HTMLElement>(FOCUSABLE);
  if (!el) return false;
  el.focus();
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  return true;
}

/**
 * One section's form. Posts every rendered field (p: marker, f: value, o: value as loaded); saveSection writes only
 * the changed ones and refuses values changed underneath (compare-and-set). `version` changes after a save, which
 * remounts the form with the stored values. Enter moves to the next field (textareas keep Enter for new lines);
 * Enter on the last field or Ctrl/Cmd+Enter runs the primary button ("Save & next" when there is a next section).
 */
export function SectionEditor({
  caseId,
  sectionId,
  sectionKey,
  version,
  fields,
  action,
  nextTitle,
  onSaved,
  onDirtyChange,
  formatAction = null,
  renderFieldBadge,
  topSlot,
}: {
  caseId: string;
  sectionId: string;
  /** Template key of the section (assist bridge, draft review). */
  sectionKey?: string;
  version: string;
  fields: WorkspaceField[];
  action: SaveAction;
  /** Title of the next section; null on the last one ("Save & next" becomes "Save"). */
  nextTitle: string | null;
  onSaved?: (intent: "stay" | "next") => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Server action behind Format (null = no Format buttons). */
  formatAction?: FormatAction | null;
  /**
   * WP6 slot: a badge for one field (cross-check), rendered in the field's footer line under the control, left.
   * Return null for nothing. Pass it from a client component (functions cannot cross the server boundary).
   */
  renderFieldBadge?: (fieldKey: string) => React.ReactNode;
  /** Rendered at the top of the form, above the fields (the section's AI draft line). */
  topSlot?: React.ReactNode;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [pending, start] = useTransition();
  const [intentPending, setIntentPending] = useState<"stay" | "next" | null>(null);
  const [result, setResult] = useState<SectionState | null>(null);
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState(false);
  const [dirty, setDirtyState] = useState(false);
  const [resets, setResets] = useState(0);
  const assistCtx = useAssist();
  const draft = useDraft();
  const review = useAiReview();
  const confirm = useConfirm();
  // Values put in by Accept / Format / fill (unsaved): non-text controls are remounted with the value as default;
  // assist ids (D62) go out as hidden a:<key> inputs. All of it resets when the stored values change (a save).
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [bumps, setBumps] = useState<Record<string, number>>({});
  const [assistIds, setAssistIds] = useState<Record<string, string>>({});
  const [seenVersion, setSeenVersion] = useState(version);
  if (seenVersion !== version) {
    setSeenVersion(version);
    setOverrides({});
    setBumps({});
    setAssistIds({});
  }

  const dirtyCb = useRef(onDirtyChange);
  useEffect(() => {
    dirtyCb.current = onDirtyChange;
  });
  const setDirty = (d: boolean) => {
    setDirtyState(d);
    dirtyCb.current?.(d);
  };
  useUnsavedChangesGuard(dirty);
  // The parent forgets this section's dirty flag when the editor goes away.
  useEffect(() => {
    const cb = dirtyCb;
    return () => cb.current?.(false);
  }, []);

  const failed = result !== null && result.error !== null;
  const conflicts = failed ? result.conflicts : {};
  const hasConflicts = Object.keys(conflicts).length > 0;
  const errors: Record<string, string> = { ...(failed ? result.fieldErrors : {}), ...clientErrors };
  const errorKeys = fields.map((f) => f.key).filter((k) => errors[k]);

  const originalOf = (f: WorkspaceField) => (f.key in conflicts ? conflicts[f.key] : f.value);

  const discard = () => {
    setOverrides({});
    setBumps({});
    setAssistIds({});
    draft?.undecide(fields.map((f) => f.key));
    setResult(null);
    setClientErrors({});
    setSummary(false);
    setResets((n) => n + 1);
    setDirty(false);
  };

  /** Puts a value into a field of this section, unsaved (see ApplyFn in assist/context). */
  const applyValue = (key: string, value: string, assistId: string | null, opts: { focus?: boolean } = {}): boolean => {
    const f = fields.find((x) => x.key === key);
    const wrap = formRef.current?.querySelector<HTMLElement>(`[data-report-field="${CSS.escape(key)}"]`);
    if (!f || !wrap) return false;
    const text = wrap.querySelector<HTMLTextAreaElement | HTMLInputElement>(`textarea[name="${FIELD_PREFIX}${key}"], input[type="text"][name="${FIELD_PREFIX}${key}"], input:not([type])[name="${FIELD_PREFIX}${key}"]`);
    if (text && (f.type === "long_text" || f.type === "text" || f.asText)) {
      // Native setter + input event: React and the dirty tracking see a typed change.
      const proto = text instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(text, value);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      setOverrides((o) => ({ ...o, [key]: value }));
      setBumps((b) => ({ ...b, [key]: (b[key] ?? 0) + 1 }));
    }
    setAssistIds((a) => {
      const n = { ...a };
      if (assistId) n[key] = assistId;
      else delete n[key];
      return n;
    });
    setDirty(true);
    if (opts.focus) requestAnimationFrame(() => formRef.current && focusField(formRef.current, key));
    return true;
  };
  const applyRef = useRef(applyValue);
  useEffect(() => {
    applyRef.current = applyValue;
  });
  const apply = useCallback((k: string, v: string, id: string | null, o?: { focus?: boolean }) => applyRef.current(k, v, id, o), []);

  useRegisterBridge({
    sectionKey: sectionKey ?? sectionId,
    longTextFields: fields.filter((f) => f.type === "long_text" && !f.asText).map((f) => ({ key: f.key, label: f.label, format: !!assistCtx?.formatKeys.has(f.key) })),
    getValue: (k) => formRef.current?.querySelector<HTMLTextAreaElement>(`[data-report-field="${CSS.escape(k)}"] textarea`)?.value ?? null,
    apply,
  });

  const acceptSuggestion = useCallback((x: Suggestion) => apply(x.key, x.value, draft?.row?.id ?? null, { focus: true }), [apply, draft?.row?.id]);
  const textareaGetters = useMemo(
    () => Object.fromEntries(fields.map((f) => [f.key, () => formRef.current?.querySelector<HTMLTextAreaElement>(`[data-report-field="${CSS.escape(f.key)}"] textarea`) ?? null])),
    [fields],
  );

  const validateOne = (key: string) => {
    const form = formRef.current;
    const f = fields.find((x) => x.key === key);
    if (!form || !f || f.type === "multi_choice") return;
    const fd = new FormData(form);
    const err = checkField(f, fd.getAll(`${FIELD_PREFIX}${key}`).map(String), originalOf(f));
    setClientErrors((prev) => {
      if ((prev[key] ?? null) === err) return prev;
      const next = { ...prev };
      if (err) next[key] = err;
      else delete next[key];
      return next;
    });
  };

  const submit = (intent: "stay" | "next") => {
    const form = formRef.current;
    if (!form || pending) return;
    const fd = new FormData(form);
    const errs: Record<string, string> = {};
    for (const f of fields) {
      const e = checkField(f, fd.getAll(`${FIELD_PREFIX}${f.key}`).map(String), originalOf(f));
      if (e) errs[f.key] = e;
    }
    setClientErrors(errs);
    if (Object.keys(errs).length) {
      setResult(null);
      setSummary(true);
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    setSummary(false);
    setIntentPending(intent);
    start(async () => {
      let r: SectionState;
      try {
        r = await action(INITIAL_SECTION_STATE, fd);
      } catch {
        r = { ...INITIAL_SECTION_STATE, error: "The section could not be saved. Check your connection and try again." };
      }
      setIntentPending(null);
      if (r.error === null) {
        setResult(null);
        setDirty(false);
        notify(r.saved ? `Saved ${r.saved} ${r.saved === 1 ? "field" : "fields"}.` : "No changes to save.", r.saved ? "success" : "info");
        const notice = saveNotice(r);
        if (notice) notify(notice, "warning");
        onSaved?.(intent);
        return;
      }
      setResult(r);
      if (Object.keys(r.conflicts).length) notify("Someone else changed this section meanwhile. Check the highlighted fields.", "warning");
      else if (Object.keys(r.fieldErrors).length) {
        setSummary(true);
        requestAnimationFrame(() => summaryRef.current?.focus());
      } else notify(r.error ?? "Not saved.", "error");
    });
  };

  /** D71: the section's boxes still holding the AI text as saved (typed-in boxes are left alone). */
  const unchangedAiKeys = () => (review ? clearableKeys(fields, review.keys, (k, t) => readLiveValue(formRef.current, k, t)) : []);

  const markAllReviewed = async () => {
    if (!review) return;
    const keys = unchangedAiKeys();
    if (!keys.length) return;
    if (await review.markReviewed(keys)) notify(`Marked ${keys.length} ${keys.length === 1 ? "box" : "boxes"} reviewed.`, "success");
  };

  /**
   * "Clear AI text…": empties the boxes that still hold unreviewed AI text, through the normal save (compare-and-set),
   * so a new Draft (e.g. after the judgement changed) can fill them. Only with no other unsaved change in the section:
   * the save reloads the section's form.
   */
  const clearUnreviewed = async () => {
    const form = formRef.current;
    if (!form || pending || !review) return;
    if (dirty) {
      notify("Save or discard your changes in this section first.", "info");
      return;
    }
    const keys = unchangedAiKeys();
    if (!keys.length) {
      notify("No unreviewed AI text left to clear in this section.", "info");
      return;
    }
    const ok = await confirm({
      title: `Clear the AI text in ${keys.length === 1 ? "this box" : `${keys.length} boxes`}?`,
      body: (
        <>
          <p>The boxes in this section that still hold AI draft text you have not reviewed are emptied and saved.</p>
          <p className="mt-2">Boxes you typed in or marked reviewed keep their text. Draft again to fill the empty boxes.</p>
        </>
      ),
      confirmLabel: keys.length === 1 ? "Clear 1 box" : `Clear ${keys.length} boxes`,
      cancelLabel: "Keep the text",
      tone: "warning",
    });
    if (!ok) return;
    const fd = new FormData();
    fd.set("case_id", caseId);
    fd.set("section_id", sectionId);
    for (const k of keys) {
      const f = fields.find((x) => x.key === k)!;
      fd.set(`${PRESENT_PREFIX}${k}`, "");
      fd.set(`${ORIGINAL_PREFIX}${k}`, f.value);
      if (f.type !== "multi_choice") fd.set(`${FIELD_PREFIX}${k}`, "");
    }
    start(async () => {
      let r: SectionState;
      try {
        r = await action(INITIAL_SECTION_STATE, fd);
      } catch {
        r = { ...INITIAL_SECTION_STATE, error: "The boxes could not be cleared. Check your connection and try again." };
      }
      if (r.error === null) {
        notify(r.saved ? `Cleared ${r.saved} ${r.saved === 1 ? "box" : "boxes"}. Draft again to fill them.` : "Nothing was cleared.", r.saved ? "success" : "info");
        return;
      }
      setResult(r);
      notify(Object.keys(r.conflicts).length ? "Someone else changed this section meanwhile. Check the highlighted fields." : (r.error ?? "Not cleared."), "warning");
    });
  };

  const buttons = (
    <>
      <Button variant="ghost" disabled={(!dirty && !failed) || pending} onClick={discard}>
        Discard
      </Button>
      {nextTitle && (
        <Button type="submit" variant="secondary" value="stay" disabled={pending} aria-disabled={pending}>
          {intentPending === "stay" ? "Saving…" : "Save"}
        </Button>
      )}
      <Button type="submit" data-enter-submit value={nextTitle ? "next" : "stay"} disabled={pending} aria-disabled={pending} title={nextTitle ? `Save, then open “${nextTitle}”` : undefined}>
        {intentPending && (intentPending === "next" || !nextTitle) ? "Saving…" : nextTitle ? "Save & next" : "Save section"}
      </Button>
    </>
  );

  return (
    <form
      ref={formRef}
      key={`${version}:${resets}`}
      noValidate
      data-enter-nav
      onSubmit={(e) => {
        e.preventDefault();
        const s = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        submit(s?.value === "stay" || !nextTitle ? "stay" : "next");
      }}
      onChange={() => !dirty && setDirty(true)}
      onInput={() => !dirty && setDirty(true)}
      onFocus={(e) => {
        const key = (e.target as HTMLElement).closest?.("[data-report-field]")?.getAttribute("data-report-field");
        if (key && e.target instanceof HTMLTextAreaElement && assistCtx) assistCtx.setLastField(key);
      }}
      onBlur={(e) => {
        const n = (e.target as unknown as HTMLInputElement).name;
        if (n?.startsWith(FIELD_PREFIX)) validateOne(n.slice(FIELD_PREFIX.length));
      }}
      className="space-y-4"
    >
      <input type="hidden" name="case_id" value={caseId} />
      <input type="hidden" name="section_id" value={sectionId} />
      {Object.entries(assistIds).map(([k, id]) => (
        <input key={k} type="hidden" name={`${ASSIST_PREFIX}${k}`} value={id} />
      ))}
      <SectionReviewLine sectionKey={sectionKey ?? sectionId} onMarkAll={markAllReviewed} onClear={clearUnreviewed} busy={pending} />
      {topSlot}

      {summary && errorKeys.length > 0 && (
        <div ref={summaryRef} tabIndex={-1} className="outline-none">
          <InlineAlert tone="danger" title={`Fix ${errorKeys.length === 1 ? "this field" : `these ${errorKeys.length} fields`} before saving`}>
            <ul className="list-disc space-y-0.5 pl-5">
              {errorKeys.map((k) => (
                <li key={k}>
                  <button type="button" className="text-left hover:underline" onClick={() => formRef.current && focusField(formRef.current, k)}>
                    {fields.find((f) => f.key === k)?.label}: {errors[k]}
                  </button>
                </li>
              ))}
            </ul>
          </InlineAlert>
        </div>
      )}
      {failed && hasConflicts && (
        <InlineAlert tone="warning" title="Someone else changed this section">
          <p>{result.error}</p>
          <p className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                discard();
                router.refresh();
              }}
            >
              Reload values
            </Button>
            <span className="self-center text-xs">Reload drops what you typed here; saving again keeps yours.</span>
          </p>
        </InlineAlert>
      )}
      {failed && !hasConflicts && Object.keys(result.fieldErrors).length === 0 && (
        <InlineAlert tone="danger" title="Not saved">
          {result.error}
        </InlineAlert>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {fields.map((f) => {
          const wide = f.type === "long_text" || f.type === "multi_choice";
          return (
            <div
              key={f.key}
              data-report-field={f.key}
              // The provenance mark sits at the end of the label line; the label keeps room for it.
              className={`relative scroll-mt-32 ${wide ? "md:col-span-2" : ""} ${valueOrigin(f.source) ? "[&>div>label]:pr-6 [&>fieldset>legend]:pr-6" : ""} ${AI_TINT}`}
            >
              <input type="hidden" name={`${PRESENT_PREFIX}${f.key}`} value="" />
              <input type="hidden" name={`${ORIGINAL_PREFIX}${f.key}`} value={originalOf(f)} />
              <Control
                key={bumps[f.key] ?? 0}
                f={f}
                values={(() => {
                  const v = overrides[f.key] ?? f.value;
                  return f.type === "multi_choice" ? parseMulti(v) : [v];
                })()}
                error={errors[f.key]}
                conflict={conflicts[f.key]}
                meta={failed ? result.conflictInfo[f.key] : undefined}
              />
              <SourceMark f={f} className="absolute top-0.5 right-0" />
              {(() => {
                const badges = (
                  <>
                    {(f.type === "text" || f.type === "long_text" || f.asText) && <DictateButton label={f.label} />}
                    {assistIds[f.key] && <AiUnsavedBadge />}
                    {renderFieldBadge?.(f.key)}
                  </>
                );
                if (f.type === "long_text" && !f.asText)
                  return (
                    <FieldFormat
                      fieldKey={f.key}
                      label={f.label}
                      canFormat={!!assistCtx?.formatKeys.has(f.key)}
                      formatAction={formatAction}
                      getTextarea={textareaGetters[f.key]}
                      apply={(k, v, id) => apply(k, v, id)}
                      left={badges}
                    />
                  );
                return <div className="mt-1 flex flex-wrap items-center gap-2 empty:hidden">{badges}</div>;
              })()}
              <AiReviewMarker fieldKey={f.key} type={f.type} saved={f.value} label={f.label} />
              <FieldSuggestion fieldKey={f.key} onAccept={acceptSuggestion} markup={!!assistCtx?.markupKeys.has(f.key)} />
            </div>
          );
        })}
      </div>

      <div ref={row} className="flex flex-wrap items-center justify-end gap-2 border-t border-border py-3">
        <span className="mr-auto flex items-center gap-2 text-sm text-text-muted" aria-live="polite">
          {dirty ? (
            <>
              <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
              Unsaved changes
            </>
          ) : (
            <span className="hidden text-xs sm:inline">Enter: next field · Ctrl+Enter: {nextTitle ? "save & next" : "save"}</span>
          )}
        </span>
        {buttons}
      </div>
      <StickyActions anchorRef={row} dirty={dirty}>
        {buttons}
      </StickyActions>
    </form>
  );
}
