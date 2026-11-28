"use client";

import { useEffect, useRef, useState, useTransition } from "react";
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
  VALUE_SOURCES,
  type SectionState,
  type WorkspaceField,
} from "@/lib/reports";
import { formatDateTime } from "@/lib/format";
import { Badge, Button, Checkbox, DateField, DateTimeField, FormField, InlineAlert, Select, StickyActions, Textarea, TextInput } from "@/components/ui";
import { notify } from "./ux-local";
import { useUnsavedChangesGuard } from "./unsaved-guard";

type SaveAction = (prev: SectionState, fd: FormData) => Promise<SectionState>;

export function SourceBadge({ f }: { f: WorkspaceField }) {
  if (!f.source) return null;
  const s = VALUE_SOURCES[f.source];
  return <Badge tone={s.tone}>{s.label}</Badge>;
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

/** "2026-11-12" → "12/11/2026"; anything else unchanged. */
function isoToDmy(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  return m ? `${m[3]}/${m[2]}/${m[1]}` : v;
}

function Control({ f, values, error, conflict, meta }: { f: WorkspaceField; values: string[]; error?: string; conflict?: string; meta?: ConflictMeta }) {
  const name = `${FIELD_PREFIX}${f.key}`;
  const value = values[0] ?? "";
  const hint =
    [
      f.asText ? `Stored as "${f.value}", which is not in the expected format. Correct it if needed.` : null,
      f.mirrored ? "Saving also updates the case record." : null,
      f.help,
    ]
      .filter(Boolean)
      .join(" · ") || undefined;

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
  if (f.type === "date") return <>{isoToDmy(f.value)}</>;
  return <span className="whitespace-pre-wrap break-words">{f.value}</span>;
}

/** The same format check the server runs (planSectionSave), for one field as typed; null = fine or unchanged. */
function checkField(f: WorkspaceField, submitted: string[], original: string): string | null {
  if (comparable(f.type, submitted) === comparable(f.type, original)) return null;
  const options = f.options.concat(f.type === "choice" && original.trim() ? [original.trim()] : []);
  return normaliseValue(f.type, submitted, asOptions(options), false).error;
}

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
  version,
  fields,
  action,
  nextTitle,
  onSaved,
  onDirtyChange,
}: {
  caseId: string;
  sectionId: string;
  version: string;
  fields: WorkspaceField[];
  action: SaveAction;
  /** Title of the next section; null on the last one ("Save & next" becomes "Save"). */
  nextTitle: string | null;
  onSaved?: (intent: "stay" | "next") => void;
  onDirtyChange?: (dirty: boolean) => void;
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
    setResult(null);
    setClientErrors({});
    setSummary(false);
    setResets((n) => n + 1);
    setDirty(false);
  };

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
      <Button type="submit" value={nextTitle ? "next" : "stay"} disabled={pending} aria-disabled={pending} title={nextTitle ? `Save, then open “${nextTitle}”` : undefined}>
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
      onBlur={(e) => {
        const n = (e.target as unknown as HTMLInputElement).name;
        if (n?.startsWith(FIELD_PREFIX)) validateOne(n.slice(FIELD_PREFIX.length));
      }}
      className="space-y-4"
    >
      <input type="hidden" name="case_id" value={caseId} />
      <input type="hidden" name="section_id" value={sectionId} />

      {summary && errorKeys.length > 0 && (
        <div ref={summaryRef} tabIndex={-1} className="outline-none">
          <InlineAlert tone="danger" title={`Fix ${errorKeys.length === 1 ? "this field" : `these ${errorKeys.length} fields`} before saving`}>
            <ul className="list-disc space-y-0.5 pl-5">
              {errorKeys.map((k) => (
                <li key={k}>
                  <button type="button" className="text-left underline hover:no-underline" onClick={() => formRef.current && focusField(formRef.current, k)}>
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
            <div key={f.key} data-report-field={f.key} className={`scroll-mt-32 ${wide ? "md:col-span-2" : ""}`}>
              <input type="hidden" name={`${PRESENT_PREFIX}${f.key}`} value="" />
              <input type="hidden" name={`${ORIGINAL_PREFIX}${f.key}`} value={originalOf(f)} />
              <Control
                f={f}
                values={f.type === "multi_choice" ? parseMulti(f.value) : [f.value]}
                error={errors[f.key]}
                conflict={conflicts[f.key]}
                meta={failed ? result.conflictInfo[f.key] : undefined}
              />
              {f.source && (
                <p className="mt-1">
                  <SourceBadge f={f} />
                </p>
              )}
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
