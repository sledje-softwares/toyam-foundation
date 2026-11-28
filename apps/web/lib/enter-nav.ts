/**
 * Enter-to-next-field for data-entry forms (opt-in with `data-enter-nav` on a <form>; see components/ui/keyboard.tsx).
 * The DOM is reduced to a list of descriptors so the decision is pure and unit-tested (enter-nav.test.ts).
 */

export type EnterNavItem = {
  /** "field": can take focus via Enter. "submit": the form's submit button. "skip": never a target. */
  kind: "field" | "submit" | "skip";
  /** Radio buttons of one group share a group key and count as one stop. */
  group?: string;
};

export type EnterNavDecision = { action: "focus"; index: number } | { action: "submit" } | { action: "none" };

/**
 * From the field at `current`, the next field to focus, or "submit" when it is the last one (only submit buttons
 * or nothing follow). Fields of the same radio group as `current` are skipped.
 */
export function nextEnterTarget(items: EnterNavItem[], current: number): EnterNavDecision {
  const here = items[current];
  if (!here || here.kind !== "field") return { action: "none" };
  for (let i = current + 1; i < items.length; i++) {
    const it = items[i];
    if (it.kind !== "field") continue;
    if (here.group && it.group === here.group) continue;
    return { action: "focus", index: i };
  }
  return { action: "submit" };
}

export type SubmitCandidate = { disabled: boolean; preferred: boolean };

/**
 * Which submit button Enter / Ctrl+Enter presses: the one marked `data-enter-submit` when there is one, else the first.
 * Returns its index, or -1 when it is disabled (a pending save) or there is none.
 */
export function pickSubmitter(buttons: SubmitCandidate[]): number {
  if (buttons.length === 0) return -1;
  const i = Math.max(0, buttons.findIndex((b) => b.preferred));
  return buttons[i].disabled ? -1 : i;
}

const TEXTLIKE_SKIP_TYPES = new Set(["hidden", "button", "reset", "image", "file", "range", "color"]);

/** Describes one form control (DOM helper, kept here so the rules sit next to the decision). */
export function describeControl(el: Element): EnterNavItem {
  const h = el as HTMLElement & { disabled?: boolean; readOnly?: boolean; type?: string; name?: string };
  if (h.closest?.("[data-enter-nav-skip]")) return { kind: "skip" };
  if (h.disabled || h.getAttribute?.("aria-disabled") === "true") return { kind: "skip" };
  if (h.tabIndex < 0) return { kind: "skip" };
  // Not rendered (display:none, closed <details>, collapsed section).
  if (typeof h.getClientRects === "function" && h.getClientRects().length === 0) return { kind: "skip" };
  const tag = el.tagName;
  if (tag === "BUTTON") return (h as HTMLButtonElement).type === "submit" ? { kind: "submit" } : { kind: "skip" };
  if (tag === "INPUT") {
    const type = (h.type ?? "text").toLowerCase();
    if (type === "submit") return { kind: "submit" };
    if (TEXTLIKE_SKIP_TYPES.has(type)) return { kind: "skip" };
    if (h.readOnly) return { kind: "skip" };
    if (type === "radio") return { kind: "field", group: `radio:${h.name}` };
    return { kind: "field" };
  }
  if (tag === "SELECT") return { kind: "field" };
  if (tag === "TEXTAREA") return h.readOnly ? { kind: "skip" } : { kind: "field" };
  return { kind: "skip" };
}

/** Whether a keydown on `el` is one Enter-nav should handle at all (single-line inputs, selects, checkboxes). */
export function handlesPlainEnter(el: Element): boolean {
  if (el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  const type = ((el as HTMLInputElement).type ?? "text").toLowerCase();
  return !TEXTLIKE_SKIP_TYPES.has(type) && type !== "submit";
}
