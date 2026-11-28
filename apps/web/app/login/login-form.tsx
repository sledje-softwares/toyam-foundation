"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { signIn, type LoginState } from "./actions";
import { enterNav } from "@/components/ux-local/enter-nav";
import { PasswordInput } from "@/components/ux-local/password-input";

export function LoginForm({ initialError, next }: { initialError: string | null; next: string }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(signIn, {
    error: initialError,
  });
  // Controlled, so a failed attempt keeps the email (React clears uncontrolled fields after an action).
  const [email, setEmail] = useState("");
  const [touched, setTouched] = useState({ email: false, password: false });
  const [password, setPassword] = useState("");
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // After a failed attempt: clear the password and put the cursor back in it.
  useEffect(() => {
    if (state.error) {
      setPassword("");
      passwordRef.current?.focus();
    }
  }, [state]);

  const emailInvalid = touched.email && !email.trim();
  const passwordInvalid = touched.password && !password;
  const input =
    "mt-1 block h-11 w-full rounded border border-border-input bg-surface px-3 text-base text-text aria-[invalid=true]:border-danger sm:h-10 sm:text-sm";
  return (
    <form action={action} {...enterNav} className="mt-6 space-y-4" noValidate>
      {/* Page to return to; the action checks it again with safeNext. */}
      <input type="hidden" name="next" value={next} />
      {state.error && (
        <p role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
          {state.error}
        </p>
      )}
      <div>
        <label htmlFor="email" className="text-sm font-medium">
          Email
        </label>
        <input
          ref={emailRef}
          id="email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the sign-in page has one purpose
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, email: true }))}
          aria-invalid={emailInvalid ? true : undefined}
          aria-describedby={emailInvalid ? "email-err" : undefined}
          required
          className={input}
        />
        {emailInvalid && (
          <p id="email-err" className="mt-1 text-sm text-danger">
            Enter your email address.
          </p>
        )}
      </div>
      <div>
        <label htmlFor="password" className="text-sm font-medium">
          Password
        </label>
        <div className="mt-1">
          <PasswordInput
            ref={passwordRef}
            id="password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, password: true }))}
            aria-invalid={passwordInvalid ? true : undefined}
            required
          />
        </div>
        {passwordInvalid && <p className="mt-1 text-sm text-danger">Enter your password.</p>}
      </div>
      <button
        type="submit"
        disabled={pending}
        aria-disabled={pending}
        className="h-11 w-full rounded bg-primary px-4 font-medium text-white hover:bg-primary-hover disabled:opacity-60"
      >
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
