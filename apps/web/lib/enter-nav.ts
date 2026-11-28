/** Enter-to-next-field logic for forms (pure, testable). TODO(foundation): replace by A's EnterNav when merged. */

export type NavTarget = { tag: string; type?: string; disabled?: boolean; hidden?: boolean; readOnly?: boolean };

/** Elements Enter moves on from: text-like inputs and selects. Not textareas, buttons, checkboxes, radios or submit inputs. */
export function enterMovesFocus(t: NavTarget): boolean {
  const tag = t.tag.toLowerCase();
  if (tag === "select") return true;
  if (tag !== "input") return false;
  const type = (t.type ?? "text").toLowerCase();
  return !["checkbox", "radio", "submit", "button", "reset", "file", "hidden", "image"].includes(type);
}

/** Index of the field to focus after `index` among `fields`, or -1 when the current one is the last (so Enter submits). */
export function nextFieldIndex(fields: NavTarget[], index: number): number {
  for (let i = index + 1; i < fields.length; i++) {
    const f = fields[i];
    if (!f.disabled && !f.hidden && !f.readOnly && f.type !== "hidden") return i;
  }
  return -1;
}
