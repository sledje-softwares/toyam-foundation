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

/** The live value of a field anywhere on the page (the draft bar sits outside the form). null = not in the DOM / unknown. */
export function readLiveValueInPage(key: string, type: string): string | null {
  const el = document.querySelector<HTMLElement>(`[name="${CSS.escape(FIELD_PREFIX + key)}"]`);
  const form = el ? (el as HTMLInputElement).form : null;
  return readLiveValue(form, key, type);
}

/**
 * "Accept all empty": only boxes that are empty in the LIVE form. A box the user typed into (even unsaved) is
 * skipped; when the live value cannot be read the saved value decides.
 */
export function pickEmptyInLive<T extends Pick<Suggestion, "key" | "type" | "current">>(xs: T[], getLive: (x: T) => string | null): T[] {
  return xs.filter((x) => (getLive(x) ?? x.current).trim() === "");
}
