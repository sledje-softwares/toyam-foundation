/**
 * Keyboard shortcut parsing and sequence matching (pure; the registry and hooks are in components/ui/shortcuts.tsx).
 *
 * Spec strings: space-separated steps, each step "+"-joined modifiers and a key.
 *   "g d"     g then d (within SEQUENCE_TIMEOUT_MS)
 *   "/"  "?"  printable keys as typed (Shift is implied by the character)
 *   "mod+k"   Ctrl+K on Windows / Linux, Cmd+K on a Mac
 *   "alt+n", "shift+enter", "escape", "arrowdown"
 */

export const SEQUENCE_TIMEOUT_MS = 1000;

export type KeyLike = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean };

const ALIASES: Record<string, string> = {
  esc: "escape",
  return: "enter",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  space: " ",
  cmd: "mod",
  ctrl: "mod",
  meta: "mod",
  option: "alt",
};

/** Canonical form of one step: "mod+alt+shift+key" in that order. */
export function normaliseStep(step: string): string {
  const raw = step === "+" ? ["+"] : step.split("+").filter((p) => p !== "");
  const parts = raw.map((p) => {
    const l = p.toLowerCase();
    return ALIASES[l] ?? l;
  });
  const key = parts.pop() ?? "";
  const mods = new Set(parts);
  return [mods.has("mod") ? "mod" : "", mods.has("alt") ? "alt" : "", mods.has("shift") ? "shift" : "", key].filter(Boolean).join("+");
}

export function parseShortcut(spec: string): string[] {
  return spec
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(normaliseStep);
}

/** Canonical step of a key event; null for lone modifier presses. */
export function eventStep(e: KeyLike): string | null {
  if (["Control", "Meta", "Alt", "Shift", "AltGraph", "CapsLock", "Dead", "Unidentified"].includes(e.key)) return null;
  let key = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  if (key === "spacebar") key = " ";
  const printable = e.key.length === 1 && e.key !== " ";
  const mods = [
    e.ctrlKey || e.metaKey ? "mod" : "",
    e.altKey ? "alt" : "",
    // "?" already says Shift; Shift+Enter / Shift+ArrowDown do not.
    e.shiftKey && !printable ? "shift" : "",
  ];
  return [...mods, key].filter(Boolean).join("+");
}

/** True when the shortcut uses Ctrl/Cmd or Alt on some step (such shortcuts may fire while typing). */
export function hasModifier(steps: string[]): boolean {
  return steps.some((s) => s.startsWith("mod+") || s.startsWith("alt+"));
}

/** Pretty label: "g d" -> ["G", "D"], "mod+k" -> ["Ctrl+K"] (["⌘K"] on a Mac). */
export function shortcutLabel(spec: string, mac = false): string[] {
  return parseShortcut(spec).map((step) =>
    step
      .split("+")
      .map((p) => {
        if (p === "mod") return mac ? "⌘" : "Ctrl";
        if (p === "alt") return mac ? "⌥" : "Alt";
        if (p === "shift") return mac ? "⇧" : "Shift";
        if (p === " ") return "Space";
        if (p.startsWith("arrow")) return { arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→" }[p] ?? p;
        return p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
      })
      .join(mac ? "" : "+"),
  );
}

export type MatchResult<T> = { kind: "match"; item: T } | { kind: "partial" } | { kind: "none" };

/**
 * Stateful matcher over a changing list of registered shortcuts. Feed it each key step with its time; it returns
 * the matched item, "partial" while a sequence is in progress, or "none". The LAST matching item wins, so a
 * registration made later (a page) overrides an earlier one (the app shell).
 */
export function createSequenceMatcher<T extends { steps: string[] }>(timeoutMs = SEQUENCE_TIMEOUT_MS) {
  let buffer: string[] = [];
  let last = 0;
  return {
    reset() {
      buffer = [];
    },
    feed(step: string, now: number, items: readonly T[]): MatchResult<T> {
      if (now - last > timeoutMs) buffer = [];
      last = now;
      const tryBuffer = (buf: string[]): MatchResult<T> => {
        let partial = false;
        for (let i = items.length - 1; i >= 0; i--) {
          const s = items[i].steps;
          if (s.length < buf.length) continue;
          const prefix = buf.every((b, j) => s[j] === b);
          if (!prefix) continue;
          if (s.length === buf.length) return { kind: "match", item: items[i] };
          partial = true;
        }
        return partial ? { kind: "partial" } : { kind: "none" };
      };
      let next = [...buffer, step];
      let r = tryBuffer(next);
      if (r.kind === "none" && buffer.length) {
        // A fresh start: in "g x g d" the second g begins a new sequence.
        next = [step];
        r = tryBuffer(next);
      }
      buffer = r.kind === "partial" ? next : [];
      return r;
    },
  };
}
