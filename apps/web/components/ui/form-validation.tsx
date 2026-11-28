"use client";

import { forwardRef, useCallback, useEffect, useRef, useState } from "react";

export type FieldRule = (value: string, form: HTMLFormElement, el: HTMLElement) => string | null | undefined;

export type SummaryError = {
  /** id of the control the link focuses. */
  id: string;
  /** Text of the link: usually "<Label>: <message>". */
  message: string;
};

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function controlsOf(form: HTMLFormElement): Control[] {
  return Array.from(form.elements).filter(
    (el): el is Control =>
      (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) &&
      !el.disabled &&
      (el as HTMLInputElement).type !== "hidden",
  );
}

/** The key a rule / error is stored under: the visible control's data-field, else its name, else its id. */
function keyOf(el: HTMLElement): string {
  return el.dataset.field || (el as HTMLInputElement).name || el.id;
}

function labelOf(el: Control): string {
  const l = el.labels?.[0]?.textContent ?? el.getAttribute("aria-label") ?? keyOf(el);
  return l.replace(/\s*\*\s*$/, "").replace(/\(required\)/, "").trim();
}

/**
 * Client validation with an error summary. Validates a field on blur and every field on submit; on a failed submit
 * the submit (and the server action) is cancelled, the summary is shown and focused, and invalid controls get
 * aria-invalid. Without a rule a field falls back to the browser's constraint validation (required, minLength,
 * pattern, type=email, and DateField's own date check), so a plain `required` attribute is enough.
 *
 *   // Destructure (reading v.errors off the whole result trips the react-hooks/refs lint).
 *   const { errors, summary, summaryRef, formProps } = useFormValidation({ rules: { title: (s) => (s.trim() ? null : "Enter a title.") } });
 *   <form {...formProps} action={…}>
 *     <ErrorSummary ref={summaryRef} errors={summary} />
 *     <FormField label="Title" error={errors.title ?? state.fieldErrors.title}>{(p) => <TextInput {...p} name="title" />}</FormField>
 *
 * Server errors are merged by passing them to FormField as before; `v.clear(key)` drops a client error.
 */
export function useFormValidation({ rules = {} }: { rules?: Record<string, FieldRule> } = {}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<SummaryError[]>([]);
  const summaryEl = useRef<HTMLDivElement | null>(null);
  const formEl = useRef<HTMLFormElement | null>(null);
  // Callback refs (not ref objects) so callers can read v.errors during render without the refs lint rule firing.
  const summaryRef = useCallback((el: HTMLDivElement | null) => {
    summaryEl.current = el;
  }, []);
  const formRef = useCallback((el: HTMLFormElement | null) => {
    formEl.current = el;
  }, []);
  const rulesRef = useRef(rules);
  useEffect(() => {
    rulesRef.current = rules;
  });
  const [focusSummary, setFocusSummary] = useState(0);

  const check = useCallback((el: Control, form: HTMLFormElement): string | null => {
    const key = keyOf(el);
    const rule = rulesRef.current[key];
    const value = el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") ? (el.checked ? el.value : "") : el.value;
    const fromRule = rule ? rule(value, form, el) : null;
    if (fromRule) return fromRule;
    if (!el.checkValidity()) {
      if (el.validity.valueMissing) return "This field is required.";
      return el.validationMessage || "Check this value.";
    }
    return null;
  }, []);

  const mark = (el: Control, error: string | null) => {
    if (error) el.setAttribute("aria-invalid", "true");
    else if (!el.dataset.serverInvalid) el.removeAttribute("aria-invalid");
  };

  const onBlur = useCallback(
    (e: React.FocusEvent<HTMLFormElement>) => {
      const el = e.target as unknown as Control;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) return;
      if (el.type === "hidden" || el.closest("[data-validate-skip]")) return;
      // Only validate a field once it has a value or has already been flagged; leaving an empty field is not an error yet.
      const key = keyOf(el);
      if (!el.value && !errors[key]) return;
      const err = check(el, e.currentTarget);
      mark(el, err);
      setErrors((cur) => {
        if ((cur[key] ?? null) === err) return cur;
        const next = { ...cur };
        if (err) next[key] = err;
        else delete next[key];
        return next;
      });
      if (!err) setSummary((s) => s.filter((x) => x.id !== el.id));
    },
    [check, errors],
  );

  const validateAll = useCallback((): boolean => {
    const form = formEl.current;
    if (!form) return true;
    const next: Record<string, string> = {};
    const list: SummaryError[] = [];
    const seen = new Set<string>();
    for (const el of controlsOf(form)) {
      if (el.closest("[data-validate-skip]")) continue;
      const key = keyOf(el);
      if (seen.has(key)) continue; // radio / checkbox groups once
      const err = check(el, form);
      mark(el, err);
      if (err) {
        seen.add(key);
        next[key] = err;
        if (!el.id) el.id = `field-${key.replace(/[^a-z0-9_-]/gi, "-")}`;
        list.push({ id: el.id, message: `${labelOf(el)}: ${err}` });
      }
    }
    setErrors(next);
    setSummary(list);
    if (list.length) setFocusSummary((n) => n + 1);
    return list.length === 0;
  }, [check]);

  const onSubmit = useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      if (!validateAll()) {
        e.preventDefault(); // React does not run the form's action when submit is prevented
        e.stopPropagation();
      }
    },
    [validateAll],
  );

  useEffect(() => {
    if (focusSummary) summaryEl.current?.focus();
  }, [focusSummary]);

  const clear = useCallback((key?: string) => {
    if (!key) {
      setErrors({});
      setSummary([]);
      return;
    }
    setErrors((cur) => {
      const n = { ...cur };
      delete n[key];
      return n;
    });
  }, []);

  return {
    errors,
    summary,
    /** Pass to <ErrorSummary ref>. */
    summaryRef,
    validateAll,
    clear,
    formProps: { ref: formRef, onSubmit, onBlur, noValidate: true as const },
  };
}

/**
 * Danger InlineAlert listing errors as links that focus the field. Renders nothing when `errors` is empty.
 * Give it the ref from useFormValidation so it is focused after a failed submit. Server-side errors can be passed too.
 */
export const ErrorSummary = forwardRef<HTMLDivElement, { errors: SummaryError[]; title?: string }>(function ErrorSummary(
  { errors, title },
  ref,
) {
  if (!errors.length) return null;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="alert"
      className="animate-slide-up rounded border border-red-300 bg-danger-soft px-4 py-3 text-sm text-danger"
    >
      <p className="font-medium">{title ?? (errors.length === 1 ? "Fix 1 field to continue" : `Fix ${errors.length} fields to continue`)}</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {errors.map((e) => (
          <li key={e.id}>
            <a
              href={`#${e.id}`}
              className="inline-flex min-h-8 items-center underline hover:no-underline"
              onClick={(ev) => {
                const el = document.getElementById(e.id);
                if (!el) return;
                ev.preventDefault();
                el.focus();
                el.scrollIntoView({ block: "center", behavior: "smooth" });
              }}
            >
              {e.message}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
});

/** Server field errors ({ key: message }) as summary items, given each field's id and label. */
export function serverErrorSummary(fieldErrors: Record<string, string | undefined>, fields: Record<string, { id: string; label: string }>): SummaryError[] {
  return Object.entries(fieldErrors)
    .filter((e): e is [string, string] => Boolean(e[1]) && Boolean(fields[e[0]]))
    .map(([k, msg]) => ({ id: fields[k].id, message: `${fields[k].label}: ${msg}` }));
}
