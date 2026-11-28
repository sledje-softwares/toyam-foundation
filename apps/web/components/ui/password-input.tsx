"use client";

import { forwardRef, useId, useState } from "react";

/** Password box with a Show/Hide toggle (44 px tap target) and a Caps Lock warning. */
export const PasswordInput = forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">>(function PasswordInput(
  { className = "", onKeyUp, onKeyDown, onBlur, ...rest },
  ref,
) {
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const warnId = useId();
  const track = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (typeof e.getModifierState === "function") setCaps(e.getModifierState("CapsLock"));
  };
  return (
    <div>
      <div className="relative">
        <input
          ref={ref}
          type={shown ? "text" : "password"}
          className={`h-11 w-full rounded border border-border-input bg-surface pl-3 pr-16 text-base text-text aria-[invalid=true]:border-danger sm:h-9 sm:text-sm ${className}`}
          aria-describedby={[caps ? warnId : null, rest["aria-describedby"]].filter(Boolean).join(" ") || undefined}
          onKeyDown={(e) => {
            track(e);
            onKeyDown?.(e);
          }}
          onKeyUp={(e) => {
            track(e);
            onKeyUp?.(e);
          }}
          onBlur={(e) => {
            setCaps(false);
            onBlur?.(e);
          }}
          {...rest}
        />
        <button
          type="button"
          onClick={() => setShown((s) => !s)}
          aria-pressed={shown}
          className="absolute inset-y-0 right-0 min-w-14 rounded-r px-3 text-sm font-medium text-primary hover:bg-primary-soft"
        >
          {shown ? "Hide" : "Show"}
          <span className="sr-only"> password</span>
        </button>
      </div>
      {caps && (
        <p id={warnId} role="status" className="mt-1 text-sm text-warning">
          Caps Lock is on.
        </p>
      )}
    </div>
  );
});
