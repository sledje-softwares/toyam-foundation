import { FIELD_PREFIX } from "@/lib/reports";
import { sameValue, type Suggestion } from "@/lib/report-draft";

/**
 * What the form holds for a field right now (typed, not yet saved). null = cannot tell (multi-choice, field not in
 * the form), so the caller falls back to the saved value.
 */
export function readLiveValue(form: HTMLFormElement | null, key: string, type: string): string | null {
  if (!form || type === "multi_choice") return null;
  const els = Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[name="${CSS.escape(FIELD_PREFIX + key)}"]`));
  if (!els.length) return null;
  const picked = els.filter((e) => !(e instanceof HTMLInputElement && (e.type === "checkbox" || e.type === "radio")) || e.checked);
  return picked.length ? picked[0].value : "";
}

export type LiveView = {
  /** fill = field (as typed) is empty, change = differs, same = already holds the suggestion. */
  kind: Suggestion["kind"];
  /** The value the suggestion is compared with (the live one when known). */
  current: string;
  /** The user typed something not yet saved, different from the saved value. */
  unsaved: boolean;
  /** The box holds text that differs from the suggestion (typed or saved): Accept must ask first (Replace / Keep mine). */
  needsConfirm: boolean;
};

export function liveView(s: Pick<Suggestion, "type" | "value" | "current">, live: string | null): LiveView {
  const current = live ?? s.current;
  const kind: Suggestion["kind"] = sameValue(s.type, current, s.value) ? "same" : current.trim() ? "change" : "fill";
  const unsaved = live !== null && !sameValue(s.type, live, s.current) && live.trim() !== "";
  return { kind, current, unsaved, needsConfirm: kind === "change" };
}
