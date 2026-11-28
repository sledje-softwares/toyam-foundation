"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { BOOLEAN_OPTIONS, FIELD_PREFIX } from "@/lib/reports";
import { AUTO_OWNER, autoTemplate, groupBySection, NOTE_MAX, NEW_CASE_IDLE, templateLabel, type NewCaseField } from "@/lib/new-case";
import {
  ButtonLink,
  Checkbox,
  DateField,
  DateTimeField,
  ErrorSummary,
  Select,
  StickyActions,
  SubmitButton,
  Textarea,
  TextInput,
  useFormValidation,
  useUnsavedChangesGuard,
  type FieldRule,
  type SummaryError,
} from "@/components/ui";
import { createCaseAction } from "./actions";
import type { InsurerWithTemplates } from "./load";

const ENTER = "transition duration-300 ease-out starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none";

const ctrlId = (key: string) => `nc-${key.replace(/[^a-z0-9_-]/gi, "-")}`;

/** Label, hint and error around one control, with a stable id (the error summary links to it). */
function Field({
  id,
  label,
  required,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  hint?: string | null;
  error?: string;
  children: (p: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => React.ReactNode;
}) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-err` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-text">
        {label}
        {required && (
          <>
            <span aria-hidden="true" className="text-danger"> *</span>
            <span className="sr-only"> (required)</span>
          </>
        )}
      </label>
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-text-muted">
          {hint}
        </p>
      )}
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {error && (
        <p id={`${id}-err`} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

const NUMBER = /^-?[\d,\s]+(\.\d+)?$/;
const AMOUNT = /^(₹|rs\.?)?\s*[\d,\s]+(\.\d{1,2})?$/i;

/** Client checks matching normaliseValue (the server checks again). Keyed by input name. */
function rulesFor(fields: NewCaseField[]): Record<string, FieldRule> {
  const rules: Record<string, FieldRule> = {};
  for (const f of fields) {
    const name = `${FIELD_PREFIX}${f.key}`;
    if (f.type === "number") rules[name] = (v) => (!v.trim() || NUMBER.test(v.trim()) ? null : "Enter a number.");
    else if (f.type === "currency") rules[name] = (v) => (!v.trim() || AMOUNT.test(v.trim()) ? null : "Enter an amount in rupees, e.g. 185000 or 1,85,000.50.");
    else if (f.type === "multi_choice" && f.required)
      rules[name] = (_v, form) => (form.querySelector(`input[name="${CSS.escape(name)}"]:checked`) ? null : "Choose at least one.");
  }
  return rules;
}

function Control({ f, values, error }: { f: NewCaseField; values: string[]; error?: string }) {
  const name = `${FIELD_PREFIX}${f.key}`;
  const id = ctrlId(f.key);
  const value = values[0] ?? "";

  if (f.type === "multi_choice") {
    return (
      <fieldset className="space-y-1" aria-describedby={error ? `${id}-err` : undefined}>
        <legend className="text-sm font-medium text-text">
          {f.label}
          {f.required && (
            <>
              <span aria-hidden="true" className="text-danger"> *</span>
              <span className="sr-only"> (required)</span>
            </>
          )}
        </legend>
        {f.help && <p className="text-xs text-text-muted">{f.help}</p>}
        <div className="flex flex-wrap gap-x-4">
          {f.options.map((o, i) => (
            <Checkbox key={o} id={i === 0 ? id : undefined} name={name} value={o} label={o} defaultChecked={values.includes(o)} className="min-h-11 sm:min-h-8" />
          ))}
        </div>
        {error && (
          <p id={`${id}-err`} className="text-sm text-danger">
            {error}
          </p>
        )}
      </fieldset>
    );
  }

  return (
    <Field id={id} label={f.label} required={f.required} hint={f.help} error={error}>
      {(p) => {
        switch (f.type) {
          case "long_text":
            return <Textarea {...p} name={name} defaultValue={value} rows={3} required={f.required} />;
          case "number":
          case "currency":
            return <TextInput {...p} name={name} defaultValue={value} inputMode="decimal" autoComplete="off" required={f.required} />;
          case "date":
            return <DateField {...p} name={name} defaultValue={value} required={f.required} />;
          case "datetime":
            return <DateTimeField {...p} name={name} defaultValue={value} required={f.required} />;
          case "boolean":
            return <Select {...p} name={name} defaultValue={value} placeholder="—" required={f.required} options={BOOLEAN_OPTIONS.map((o) => ({ value: o, label: o }))} />;
          case "choice":
            return f.options.length ? (
              <Select {...p} name={name} defaultValue={value} placeholder="—" required={f.required} options={f.options.map((o) => ({ value: o, label: o }))} />
            ) : (
              <TextInput {...p} name={name} defaultValue={value} autoComplete="off" required={f.required} />
            );
          default:
            return <TextInput {...p} name={name} defaultValue={value} autoComplete="off" required={f.required} />;
        }
      }}
    </Field>
  );
}

/** The fields of one template (remounted when the template changes, so its action state starts fresh). */
function CaseFieldsForm({
  templateId,
  fields,
  owners,
  cancelHref,
  onDirty,
}: {
  templateId: string;
  fields: NewCaseField[];
  owners: { value: string; label: string }[] | null;
  cancelHref: string;
  onDirty: () => void;
}) {
  const [state, formAction] = useActionState(createCaseAction, NEW_CASE_IDLE);
  const attempt = state.attempt ?? 0;
  const v = (key: string) => state.values[key] ?? [];
  const { errors: clientErrors, summary, summaryRef, formRef, formProps } = useFormValidation({ rules: rulesFor(fields) });
  const { onSubmit, onBlur } = formProps;
  const row = useRef<HTMLDivElement>(null);
  const required = fields.filter((f) => f.required).length;
  // Required fields with a value: counted on input; after a failed attempt, from the values sent back.
  const [typed, setTyped] = useState<{ attempt: number; n: number } | null>(null);
  const filled =
    typed && typed.attempt === attempt
      ? typed.n
      : fields.filter((f) => f.required && (state.values[f.key] ?? []).some((x) => x.trim())).length;

  const countFilled = (form: HTMLFormElement) => {
    let n = 0;
    for (const f of fields) {
      if (!f.required) continue;
      const name = `${FIELD_PREFIX}${f.key}`;
      const els = Array.from(form.querySelectorAll<HTMLInputElement>(`[name="${CSS.escape(name)}"]`));
      if (f.type === "multi_choice" ? els.some((e) => e.checked) : els.some((e) => e.value.trim())) n += 1;
    }
    setTyped({ attempt, n });
  };

  // Server field errors (e.g. a duplicate claim no.) as summary links.
  const labels: Record<string, string> = { owner: "Owner", note: "Staff note" };
  for (const f of fields) labels[f.key] = f.label;
  const serverSummary: SummaryError[] = Object.entries(state.fieldErrors)
    .filter(([k]) => labels[k])
    .map(([k, msg]) => ({ id: ctrlId(k), message: `${labels[k]}: ${msg}` }));
  const err = (key: string) => clientErrors[`${FIELD_PREFIX}${key}`] ?? state.fieldErrors[key];

  return (
    <form
      key={attempt}
      ref={formRef}
      onSubmit={onSubmit}
      onBlur={onBlur}
      noValidate
      action={formAction}
      data-enter-nav
      onInput={(e) => {
        onDirty();
        countFilled(e.currentTarget);
      }}
      className={`space-y-5 ${ENTER}`}
    >
      <input type="hidden" name="template_id" value={templateId} />
      <ErrorSummary
        ref={summaryRef}
        errors={summary.length ? summary : serverSummary}
        title={state.error && !summary.length ? `Case not created: ${state.error}` : undefined}
      />
      {state.error && !serverSummary.length && !summary.length && (
        <p role="alert" className="rounded border border-red-300 bg-danger-soft px-4 py-3 text-sm text-danger">
          Case not created: {state.error}
        </p>
      )}

      {groupBySection(fields).map((g, i) => (
        <section key={`${i}-${g.title ?? ""}`} className="rounded border border-border bg-surface p-4">
          {g.title && <h2 className="mb-3 text-base font-semibold">{g.title}</h2>}
          <div className="grid gap-4 md:grid-cols-2">
            {g.fields.map((f) => (
              <div key={f.key} className={f.type === "long_text" || f.type === "multi_choice" ? "md:col-span-2" : undefined}>
                <Control f={f} values={v(f.key)} error={err(f.key)} />
              </div>
            ))}
          </div>
        </section>
      ))}

      <section className="space-y-4 rounded border border-border bg-surface p-4">
        <h2 className="text-base font-semibold">Assignment</h2>
        {owners ? (
          <Field id={ctrlId("owner")} label="Owner" hint="Automatic assignment follows the assignment rules and availability." error={state.fieldErrors.owner}>
            {(p) => (
              <Select {...p} name="owner" defaultValue={v("owner")[0] ?? AUTO_OWNER} options={[{ value: AUTO_OWNER, label: "Assign automatically" }, ...owners]} />
            )}
          </Field>
        ) : (
          <p className="text-sm text-text">This case will be assigned to you.</p>
        )}
        <Field id={ctrlId("note")} label="Staff note (optional)" hint={`Shown in the case thread to office staff only. At most ${NOTE_MAX} characters.`} error={state.fieldErrors.note}>
          {(p) => <Textarea {...p} name="note" defaultValue={v("note")[0] ?? ""} rows={3} maxLength={NOTE_MAX} />}
        </Field>
      </section>

      <div ref={row} className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
        <span className="hidden text-xs text-text-muted sm:mr-auto sm:inline">Enter moves to the next field · Ctrl+Enter creates the case</span>
        <ButtonLink variant="secondary" href={cancelHref} className="min-h-11 sm:min-h-9">
          Cancel
        </ButtonLink>
        <SubmitButton pendingLabel="Creating…">Create case</SubmitButton>
      </div>
      <StickyActions anchorRef={row} status={required ? <span className="tabular-nums">{filled} of {required} required filled</span> : null}>
        <SubmitButton pendingLabel="Creating…">Create case</SubmitButton>
      </StickyActions>
    </form>
  );
}

/**
 * /cases/new on one page: insurer → template (automatic when the insurer has one in use; otherwise radio cards,
 * arrow keys move) → the template's intake fields. Enter moves field to field, Ctrl+Enter creates; fields are checked
 * on blur with an error summary on submit; leaving with typed values asks first.
 */
export function NewCaseForm({
  insurers,
  fields,
  owners,
  initial,
  cancelHref,
}: {
  insurers: InsurerWithTemplates[];
  fields: Record<string, NewCaseField[]>;
  /** null: the caller is an office employee and becomes the owner. */
  owners: { value: string; label: string }[] | null;
  initial: { insurerId: string; templateId: string };
  cancelHref: string;
}) {
  const [insurerId, setInsurerId] = useState(initial.insurerId);
  const [templateId, setTemplateId] = useState(initial.templateId);
  const [dirty, setDirty] = useState(false);
  const { confirmLeave } = useUnsavedChangesGuard(dirty, { body: "The values typed for this case are lost if you switch or leave." });
  const insurer = insurers.find((i) => i.id === insurerId) ?? null;
  const template = insurer?.templates.find((t) => t.id === templateId) ?? null;
  const focusFields = useRef(false);
  const formBox = useRef<HTMLDivElement>(null);

  const syncUrl = (ins: string, tpl: string) => {
    const p = new URLSearchParams();
    if (tpl) p.set("template", tpl);
    else if (ins) p.set("insurer", ins);
    const qs = p.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  };

  const pickInsurer = async (id: string) => {
    if (id === insurerId) return;
    if (templateId && !(await confirmLeave())) return;
    const next = insurers.find((i) => i.id === id);
    const tpl = next ? autoTemplate(next.templates) : "";
    setDirty(false);
    setInsurerId(id);
    setTemplateId(tpl);
    focusFields.current = Boolean(tpl);
    syncUrl(id, tpl);
  };

  const pickTemplate = async (id: string) => {
    if (id === templateId) return;
    if (templateId && !(await confirmLeave())) return;
    setDirty(false);
    setTemplateId(id);
    syncUrl(insurerId, id);
  };

  // An automatic template choice moves straight on to the first field.
  useEffect(() => {
    if (!focusFields.current) return;
    focusFields.current = false;
    formBox.current?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea")?.focus({ preventScroll: false });
  }, [templateId]);

  return (
    <div className="max-w-3xl space-y-5 pb-4">
      <section aria-labelledby="nc-pick-h" className="rounded border border-border bg-surface p-4">
        <h2 id="nc-pick-h" className="sr-only">
          Insurer and template
        </h2>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,18rem)_1fr] sm:items-start">
          <div className="space-y-1">
            <label htmlFor="nc-insurer" className="block text-sm font-medium">
              Insurer
            </label>
            {insurers.length === 1 ? (
              <p className="flex min-h-9 items-center text-sm">
                {insurers[0].name} ({insurers[0].code})
              </p>
            ) : (
              <Select
                id="nc-insurer"
                value={insurerId}
                autoFocus={!insurerId}
                onChange={(e) => void pickInsurer(e.target.value)}
                placeholder="Choose the insurer"
                options={insurers.map((i) => ({ value: i.id, label: `${i.name} (${i.code})` }))}
                className="h-11 sm:h-9"
              />
            )}
          </div>

          {insurer && (
            <div className={`space-y-1 ${ENTER}`}>
              {insurer.templates.length === 1 ? (
                <>
                  <p className="text-sm font-medium">Template</p>
                  <p className="flex min-h-9 flex-wrap items-center gap-x-2 text-sm">
                    <span className="font-medium">{templateLabel(insurer.templates[0])}</span>
                    <span className="text-text-muted">{insurer.templates[0].name}</span>
                    <span className="text-xs text-text-muted">(the only one in use)</span>
                  </p>
                </>
              ) : (
                <fieldset>
                  <legend className="text-sm font-medium">Template</legend>
                  <p className="text-xs text-text-muted">Arrow keys move between templates.</p>
                  <div className="mt-2 grid gap-2">
                    {insurer.templates.map((t) => {
                      const on = t.id === templateId;
                      return (
                        <label
                          key={t.id}
                          className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm transition-colors duration-150 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus ${
                            on ? "border-primary bg-primary-soft ring-1 ring-primary" : "border-border hover:border-border-input"
                          }`}
                        >
                          <input
                            type="radio"
                            name="nc-template"
                            value={t.id}
                            checked={on}
                            onChange={() => void pickTemplate(t.id)}
                            className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none"
                          />
                          <span>
                            <span className="block font-medium">{templateLabel(t)}</span>
                            <span className="block text-text-muted">{t.name}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}
            </div>
          )}
        </div>
      </section>

      {template ? (
        <div ref={formBox}>
          <p className="mb-3 text-sm text-text-muted">Fill the fields the insurer gave you. The rest of the report is filled later in the report workspace.</p>
          <CaseFieldsForm
            key={template.id}
            templateId={template.id}
            fields={fields[template.id] ?? []}
            owners={owners}
            cancelHref={cancelHref}
            onDirty={() => setDirty(true)}
          />
        </div>
      ) : (
        <p className="rounded border border-dashed border-border-input px-4 py-6 text-center text-sm text-text-muted">
          {insurer ? "Choose a template to see its fields." : "Choose the insurer first. Its template is picked for you when it has only one."}
        </p>
      )}
    </div>
  );
}
