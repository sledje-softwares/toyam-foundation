"use client";

import { useEffect } from "react";
import { describeControl, handlesPlainEnter, nextEnterTarget, pickSubmitter } from "@/lib/enter-nav";

/**
 * Keyboard data entry for forms marked `data-enter-nav`:
 *   Enter            in a single-line input / select / checkbox: focus the next field (DOM order; hidden, disabled,
 *                    read-only and non-submit buttons skipped; a radio group counts once). On the last field: submit.
 *   Ctrl/Cmd+Enter   anywhere in the form, textareas included: submit.
 *   Enter in a textarea stays a new line. Widgets that use Enter themselves (combobox, date picker) call
 *   preventDefault() or set aria-expanded="true" on the input, and are left alone. `data-enter-nav-skip` on a
 *   control (or a wrapper) removes it from the order.
 * The submitter is the button marked `data-enter-submit`, else the first submit button.
 * Submitting uses form.requestSubmit(), so onSubmit validation and server actions run as for a click.
 */
export function enterNavKeyDown(e: KeyboardEvent | React.KeyboardEvent) {
  if (e.key !== "Enter" || e.defaultPrevented || ("isComposing" in e && e.isComposing) || e.altKey) return;
  const el = e.target as HTMLElement | null;
  if (!el || !(el instanceof HTMLElement)) return;
  const form = (el as HTMLInputElement).form ?? el.closest("form");
  if (!form || !form.hasAttribute("data-enter-nav")) return;

  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    submit(form);
    return;
  }
  if (e.shiftKey) return;
  if (!handlesPlainEnter(el)) return;
  if (el.getAttribute("aria-expanded") === "true") return;

  const controls = Array.from(form.elements) as HTMLElement[];
  const items = controls.map(describeControl);
  const current = controls.indexOf(el);
  const d = nextEnterTarget(items, current);
  if (d.action === "none") return;
  e.preventDefault();
  if (d.action === "submit") {
    submit(form);
    return;
  }
  let target = controls[d.index];
  // Entering a radio group: its checked radio, else the first.
  if (target instanceof HTMLInputElement && target.type === "radio" && target.name) {
    const checked = controls.find((c) => c instanceof HTMLInputElement && c.type === "radio" && c.name === target.getAttribute("name") && c.checked);
    if (checked) target = checked;
  }
  target.focus();
  if (target instanceof HTMLInputElement && typeof target.select === "function" && /^(text|search|tel|url|email|number|)$/.test(target.type)) {
    try {
      target.select();
    } catch {
      // some input types do not support selection
    }
  }
}

function submit(form: HTMLFormElement) {
  const buttons = Array.from(form.querySelectorAll<HTMLElement>('button[type="submit"], input[type="submit"]'));
  const i = pickSubmitter(
    buttons.map((el) => ({ disabled: (el as HTMLButtonElement).disabled, preferred: el.hasAttribute("data-enter-submit") })),
  );
  // None, or the chosen one is disabled (pending save): do nothing.
  if (i < 0) {
    if (buttons.length === 0) form.requestSubmit();
    return;
  }
  form.requestSubmit(buttons[i]);
}

/** Installs the document-level Enter-nav handler (mounted once by <UxProvider>). */
export function EnterNavListener() {
  useEffect(() => {
    const h = (e: KeyboardEvent) => enterNavKeyDown(e);
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, []);
  return null;
}
