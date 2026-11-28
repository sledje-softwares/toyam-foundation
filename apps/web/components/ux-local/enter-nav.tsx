"use client";

// TODO(foundation): replace with A's EnterNav / StickyActions / error summary from components/ui when merged.
import { enterMovesFocus, nextFieldIndex } from "@/lib/enter-nav";

/**
 * onKeyDown for a <form>: Enter in a text field moves to the next field; in the last field it submits.
 * Ctrl/Cmd+Enter submits from anywhere (also from a textarea). Spread on the form: <form {...enterNav}>.
 */
export const enterNav = {
  onKeyDown(e: React.KeyboardEvent<HTMLFormElement>) {
    if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing) return;
    const form = e.currentTarget;
    const el = e.target as HTMLElement;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      form.requestSubmit();
      return;
    }
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
    if (!enterMovesFocus({ tag: el.tagName, type: el instanceof HTMLInputElement ? el.type : undefined })) return;
    const fields = Array.from(form.elements).filter(
      (x): x is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
        (x instanceof HTMLInputElement || x instanceof HTMLSelectElement || x instanceof HTMLTextAreaElement) &&
        x.type !== "radio" &&
        x.type !== "checkbox",
    );
    const idx = fields.indexOf(el as (typeof fields)[number]);
    if (idx < 0) return;
    e.preventDefault();
    const next = nextFieldIndex(
      fields.map((f) => ({
        tag: f.tagName,
        type: f.type,
        disabled: f.disabled,
        readOnly: "readOnly" in f && f.readOnly,
        hidden: f.offsetParent === null,
      })),
      idx,
    );
    if (next === -1) form.requestSubmit();
    else fields[next].focus();
  },
};

/** Sticky bottom action bar for long forms; stays above the phone's home indicator. */
export function StickyActions({ children }: { children: React.ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-4 mt-4 flex flex-col-reverse gap-2 border-t border-border bg-bg/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:mx-0 sm:flex-row sm:justify-end sm:px-0 [&>*]:min-h-11 sm:[&>*]:min-h-9">
      {children}
    </div>
  );
}

/** Lists field errors above a form; each entry moves focus to its field (found by name). */
export function ErrorSummary({ errors, labels }: { errors: Record<string, string | undefined>; labels: Record<string, string> }) {
  const items = Object.entries(errors).filter((e): e is [string, string] => Boolean(e[1]));
  if (items.length === 0) return null;
  const focus = (name: string) => {
    const el = document.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`);
    el?.focus();
    el?.scrollIntoView({ block: "center" });
  };
  return (
    <div role="alert" className="rounded border border-red-300 bg-danger-soft px-4 py-3 text-sm text-danger">
      <p className="font-medium">{items.length === 1 ? "1 field needs attention" : `${items.length} fields need attention`}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {items.map(([name, msg]) => (
          <li key={name}>
            <button type="button" onClick={() => focus(name)} className="min-h-8 text-left underline hover:no-underline">
              {labels[name] ?? name}: {msg}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
