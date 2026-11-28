"use client";

import { useActionState, useRef, useState } from "react";
import { signIn, type LoginState } from "./actions";
import { enterNavKeyDown } from "@/components/ui/enter-nav";
import { PasswordInput } from "@/components/ui/password-input";

export function LoginForm({ initialError, next }: { initialError: string | null; next: string }) {
  const [email, setEmail] = useState("");
  const [touched, setTouched] = useState({ email: false, password: false });
  const [password, setPassword] = useState("");
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  // After a failed attempt: clear the password and put the cursor back in it. The email stays (controlled).
  const [state, action, pending] = useActionState<LoginState, FormData>(
    async (prev, fd) => {
      const r = await signIn(prev, fd);
      if (r.error) {
        setPassword("");
        passwordRef.current?.focus();
      }
      return r;
    },
    { error: initialError },
  );

  const emailInvalid = touched.email && !email.trim();
  const passwordInvalid = touched.password && !password;
  const input =
    "mt-1.5 block h-12 w-full rounded-xl border border-transparent bg-[#f2f2f5] px-4 text-base text-text placeholder:text-slate-400 transition-[background-color,border-color,box-shadow] duration-[var(--motion-fast)] hover:bg-[#ececf0] focus:border-primary focus:bg-white focus:shadow-[0_0_0_4px_rgb(30_64_175/0.12)] focus-visible:outline-none! aria-[invalid=true]:border-danger aria-[invalid=true]:bg-danger-soft sm:text-[15px]";
  return (
    <form action={action} data-enter-nav onKeyDown={enterNavKeyDown} className="mt-7 space-y-5" noValidate>
      {/* Page to return to; the action checks it again with safeNext. */}
      <input type="hidden" name="next" value={next} />
      {state.error && (
        <div role="alert" className="flex gap-2.5 rounded-xl border border-red-200 bg-danger-soft px-3 py-2.5 text-sm text-red-900">
          <svg aria-hidden="true" viewBox="0 0 20 20" className="mt-0.5 h-4 w-4 shrink-0 text-danger" fill="currentColor">
            <path
              fillRule="evenodd"
              d="M10 18a8 8 0 100-16 8 8 0 000 16zm-.75-11.5a.75.75 0 011.5 0v4a.75.75 0 01-1.5 0v-4zM10 14.5a1 1 0 100-2 1 1 0 000 2z"
              clipRule="evenodd"
            />
          </svg>
          <p>{state.error}</p>
        </div>
      )}
      <div>
        <label htmlFor="email" className="text-sm font-medium">
          Work email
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
          placeholder="name@company.com"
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
        {/* Round the Show button's hover fill to match the input's corners. */}
        <div className="mt-1.5 [&_button]:rounded-r-xl">
          <PasswordInput
            className="h-12! rounded-xl! border-transparent! bg-[#f2f2f5]! pl-4! transition-[background-color,border-color,box-shadow] duration-[var(--motion-fast)] hover:bg-[#ececf0]! focus:border-primary! focus:bg-white! focus:shadow-[0_0_0_4px_rgb(30_64_175/0.12)] focus-visible:outline-none! aria-[invalid=true]:border-danger! aria-[invalid=true]:bg-danger-soft! sm:text-[15px]!"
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
        className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-primary px-4 text-[15px] font-semibold text-white shadow-[0_6px_16px_-6px_rgb(30_64_175/0.6)] transition-[background-color,transform] duration-[var(--motion-fast)] hover:bg-primary-hover active:scale-[0.98] disabled:cursor-wait disabled:opacity-70"
      >
        {pending && (
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 animate-spin" fill="none">
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
            <path d="M21 12a9 9 0 00-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
          </svg>
        )}
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
