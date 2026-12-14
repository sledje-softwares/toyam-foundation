"use client";

import { useActionState, useState } from "react";
import { ErrorSummary, FormField, InlineAlert, SubmitButton, TextInput, serverErrorSummary, toast, useUnsavedChangesGuard } from "@/components/ui";
import { formRows, labelField, numberField, SOS_LABEL_MAX, SOS_NUMBER_SLOTS, type NumberRowInput, type SosSmsNumber } from "@/lib/sos-numbers";
import { saveSosNumbersAction, type SosNumbersState } from "./numbers-actions";

const INITIAL: SosNumbersState = { error: null, fieldErrors: {} };
const FIELDS = Object.fromEntries(
  SOS_NUMBER_SLOTS.flatMap((slot) => [
    [numberField(slot), { id: `sos-${numberField(slot)}`, label: `Number ${slot}` }],
    [labelField(slot), { id: `sos-${labelField(slot)}`, label: `Label ${slot}` }],
  ]),
);

/** Admin: the two SOS SMS numbers (number + label each), saved together with set_sos_sms_numbers. */
export function SosNumbersForm({ saved }: { saved: SosSmsNumber[] }) {
  const [rows, setRows] = useState<NumberRowInput[]>(() => formRows(saved));
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty, { title: "Discard changes to the SOS numbers?" });
  const [state, action] = useActionState(async (prev: SosNumbersState, fd: FormData) => {
    const r = await saveSosNumbersAction(prev, fd);
    if (r.saved) {
      setRows(formRows(r.saved));
      setDirty(false);
      if (r.message) toast(r.message);
    }
    return r;
  }, INITIAL);

  const set = (i: number, key: keyof NumberRowInput) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
    setDirty(true);
  };

  return (
    <form action={action} data-enter-nav noValidate className="space-y-4">
      {state.error && <InlineAlert tone="danger">{state.error}</InlineAlert>}
      <ErrorSummary errors={serverErrorSummary(state.fieldErrors, FIELDS)} />
      {SOS_NUMBER_SLOTS.map((slot, i) => (
        <fieldset key={slot} className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
          <legend className="sr-only">SOS number {slot}</legend>
          <FormField id={FIELDS[numberField(slot)].id} label={`Number ${slot}`} error={state.fieldErrors[numberField(slot)]}>
            {(p) => (
              <TextInput
                {...p}
                name={numberField(slot)}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                placeholder="10-digit mobile"
                value={rows[i]?.number ?? ""}
                onChange={set(i, "number")}
              />
            )}
          </FormField>
          <FormField id={FIELDS[labelField(slot)].id} label={`Label ${slot}`} error={state.fieldErrors[labelField(slot)]}>
            {(p) => (
              <TextInput
                {...p}
                name={labelField(slot)}
                maxLength={SOS_LABEL_MAX}
                autoComplete="off"
                placeholder="e.g. Orchestrator's phone"
                value={rows[i]?.label ?? ""}
                onChange={set(i, "label")}
              />
            )}
          </FormField>
        </fieldset>
      ))}
      <p className="text-xs text-text-muted">Leave a number empty to use only one.</p>
      <div className="[&_button]:min-h-11 [&_button]:w-full sm:[&_button]:min-h-9 sm:[&_button]:w-auto">
        <SubmitButton>Save</SubmitButton>
      </div>
    </form>
  );
}
