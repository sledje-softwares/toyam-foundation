"use client";

import { useActionState, useState } from "react";
import { ErrorSummary, FormField, InlineAlert, PasswordInput, SubmitButton, serverErrorSummary, toast } from "@/components/ui";
import { PASSWORD_HINT, passwordErrors } from "@/lib/password-rules";
import { changePassword, type PasswordState } from "./actions";

const INITIAL: PasswordState = { error: null, fieldErrors: {}, done: false };
const FIELDS = { password: { id: "pw-new", label: "New password" }, confirm: { id: "pw-confirm", label: "Confirm password" } };

export function PasswordForm() {
  const [values, setValues] = useState({ password: "", confirm: "" });
  const [blurred, setBlurred] = useState({ password: false, confirm: false });
  const [state, action] = useActionState(async (prev: PasswordState, fd: FormData) => {
    const r = await changePassword(prev, fd);
    if (r.done) {
      toast("Password changed.");
      setValues({ password: "", confirm: "" });
      setBlurred({ password: false, confirm: false });
    }
    return r;
  }, INITIAL);

  // Local checks show on blur; the server's answer wins after a submit.
  const local = passwordErrors(values);
  const shown = (k: "password" | "confirm") => state.fieldErrors[k] ?? (blurred[k] ? local[k] : undefined);
  const errors = { password: shown("password"), confirm: shown("confirm") };
  const set = (k: "password" | "confirm") => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [k]: e.target.value }));
  const blur = (k: "password" | "confirm") => () => setBlurred((b) => ({ ...b, [k]: true }));

  return (
    <form action={action} data-enter-nav className="max-w-md space-y-4" noValidate>
      {state.error && <InlineAlert tone="danger">{state.error}</InlineAlert>}
      <ErrorSummary errors={serverErrorSummary(errors, FIELDS)} />
      <FormField id="pw-new" label="New password" required error={errors.password} hint={PASSWORD_HINT}>
        {(p) => <PasswordInput {...p} name="password" autoComplete="new-password" value={values.password} onChange={set("password")} onBlur={blur("password")} />}
      </FormField>
      <FormField id="pw-confirm" label="Confirm password" required error={errors.confirm}>
        {(p) => <PasswordInput {...p} name="confirm" autoComplete="new-password" value={values.confirm} onChange={set("confirm")} onBlur={blur("confirm")} />}
      </FormField>
      <div className="[&_button]:min-h-11 [&_button]:w-full sm:[&_button]:min-h-9 sm:[&_button]:w-auto">
        <SubmitButton pendingLabel="Changing…">Change password</SubmitButton>
      </div>
    </form>
  );
}
