"use client";

import { useActionState, useRef, useState } from "react";
import { ButtonLink, ErrorSummary, FormField, InlineAlert, StickyActions, SubmitButton, TextInput, serverErrorSummary, useUnsavedChangesGuard } from "@/components/ui";
import { FIELD_SIGN_IN } from "@/lib/auth-config";
import { formatPhone, ROLE_LABELS } from "@/lib/format";
import { newUserErrors, ROLES, type UserFormValues } from "@/lib/user-form";
import { createUserAction, type CreateState } from "../actions";
import { TempPassword } from "../temp-password";

const fid = (k: string) => `nu-${k}`;
const FIELDS = Object.fromEntries(Object.entries({ full_name: "Full name", role: "Role", region: "Region", email: "Email", phone: "Mobile number" }).map(([k, label]) => [k, { id: fid(k), label }]));
const INITIAL: CreateState = { error: null, fieldErrors: {}, values: { full_name: "", role: "", region: "", email: "", phone: "" }, created: null };

export function NewUserForm({ regions }: { regions: string[] }) {
  const [state, action] = useActionState(createUserAction, INITIAL);
  const row = useRef<HTMLDivElement>(null);
  const [vals, setVals] = useState<UserFormValues>(state.values);
  const [blurred, setBlurred] = useState<Partial<Record<keyof UserFormValues, boolean>>>({});
  const role = vals.role;
  const field = role === "field";
  const dirty = !state.created && Object.values(vals).some(Boolean);
  useUnsavedChangesGuard(dirty);
  const set = (k: keyof UserFormValues) => (ev: React.ChangeEvent<HTMLInputElement>) => setVals((p) => ({ ...p, [k]: ev.target.value }));
  const blur = (k: keyof UserFormValues) => () => setBlurred((b) => ({ ...b, [k]: true }));
  // Checks run on blur; the server's answer for a field wins after a submit.
  const local = newUserErrors(vals, FIELD_SIGN_IN);
  const e: Partial<Record<keyof UserFormValues, string>> = {};
  for (const k of ["full_name", "role", "region", "email", "phone"] as const) e[k] = state.fieldErrors[k] ?? (blurred[k] ? local[k] : undefined);
  const emailRequired = !field || FIELD_SIGN_IN === "email_password";

  if (state.created) {
    const c = state.created;
    return (
      <section aria-labelledby="created-title" className="max-w-xl space-y-4 rounded-lg border border-border bg-surface p-6">
        <h2 id="created-title" className="text-xl font-semibold">
          {c.full_name} can now sign in
        </h2>
        <dl className="space-y-1 text-sm">
          {c.phone && (
            <div className="flex gap-3">
              <dt className="w-32 text-text-muted">Mobile number</dt>
              <dd>{formatPhone(c.phone)}</dd>
            </div>
          )}
          {c.email && (
            <div className="flex gap-3">
              <dt className="w-32 text-text-muted">Email</dt>
              <dd>{c.email}</dd>
            </div>
          )}
        </dl>
        {c.temporary_password ? (
          <TempPassword password={c.temporary_password} />
        ) : (
          <InlineAlert>No password was created. They sign in with a code sent to their mobile number.</InlineAlert>
        )}
        <div className="flex justify-end [&>a]:min-h-11 [&>a]:w-full sm:[&>a]:min-h-9 sm:[&>a]:w-auto">
          <ButtonLink href={`/admin/users/${c.user_id}`}>Open user</ButtonLink>
        </div>
      </section>
    );
  }

  return (
    <form action={action} data-enter-nav className="max-w-xl space-y-4" noValidate>
      {state.error && <InlineAlert tone="danger">{state.error}</InlineAlert>}
      <ErrorSummary errors={serverErrorSummary(e, FIELDS)} />
      <FormField id={fid("full_name")} label="Full name" required error={e.full_name}>
        {(p) => <TextInput {...p} name="full_name" value={vals.full_name} onChange={set("full_name")} onBlur={blur("full_name")} autoComplete="off" />}
      </FormField>
      <fieldset id={fid("role")} tabIndex={-1} aria-describedby={e.role ? "role-err" : undefined}>
        <legend className="text-sm font-medium">
          Role <span aria-hidden="true" className="text-danger">*</span>
        </legend>
        <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
          {ROLES.map((r) => (
            <label key={r} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
              <input type="radio" name="role" value={r} checked={role === r} className="size-5" onChange={() => { setVals((p) => ({ ...p, role: r })); setBlurred((b) => ({ ...b, role: true })); }} />
              {ROLE_LABELS[r]}
            </label>
          ))}
        </div>
        {e.role && (
          <p id="role-err" className="mt-1 text-sm text-danger">
            {e.role}
          </p>
        )}
      </fieldset>
      <FormField
        id={fid("region")}
        label="Region"
        required={field}
        hint={field ? "Used to pick operators for a case area." : "Optional for office staff."}
        error={e.region}
      >
        {(p) => (
          <>
            <TextInput {...p} name="region" list="region-options" value={vals.region} onChange={set("region")} onBlur={blur("region")} autoComplete="off" />
            <datalist id="region-options">
              {regions.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
          </>
        )}
      </FormField>
      <h2 className="border-t border-border pt-3 text-sm font-semibold">Sign-in details</h2>
      <FormField
        id={fid("phone")}
        label="Mobile number"
        required={field}
        hint={field ? "Field operators sign in with this number. 10-digit Indian mobile." : "Optional for staff."}
        error={e.phone}
      >
        {(p) => <TextInput {...p} name="phone" type="tel" inputMode="tel" value={vals.phone} onChange={set("phone")} onBlur={blur("phone")} autoComplete="off" placeholder="98000 00001" />}
      </FormField>
      <FormField id={fid("email")} label="Email" required={emailRequired} hint={emailRequired ? "Used to sign in to the web app." : "Optional for field operators."} error={e.email}>
        {(p) => <TextInput {...p} name="email" type="email" value={vals.email} onChange={set("email")} onBlur={blur("email")} inputMode="email" autoCapitalize="none" autoComplete="off" />}
      </FormField>
      <p className="text-sm text-text-muted">
        {field && FIELD_SIGN_IN === "mobile_otp" ? "No password is created; they sign in with a code." : "A temporary password is created when you save."}
      </p>
      <div ref={row} className="flex justify-end gap-2">
        <ButtonLink href="/admin/users" variant="secondary">
          Cancel
        </ButtonLink>
        <SubmitButton pendingLabel="Adding…">Add user</SubmitButton>
      </div>
      <StickyActions anchorRef={row} dirty={dirty}>
        <ButtonLink href="/admin/users" variant="secondary">
          Cancel
        </ButtonLink>
        <SubmitButton pendingLabel="Adding…">Add user</SubmitButton>
      </StickyActions>
    </form>
  );
}
