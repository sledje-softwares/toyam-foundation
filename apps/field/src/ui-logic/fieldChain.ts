// Keyboard chaining for forms: Enter on a field moves to the next enabled field; on the last one it submits.
// Pure logic; the React hook is in src/ui/keyboard.tsx.

export type LastReturnKey = 'done' | 'send' | 'go';

/** Index of the next enabled field after `index`, or null when there is none (then the form submits). */
export function nextFieldIndex(index: number, enabled: readonly boolean[]): number | null {
  for (let i = index + 1; i < enabled.length; i++) if (enabled[i]) return i;
  return null;
}

/** What a field's return key does: "next" with a target, or the last key that submits. */
export function chainStep(
  index: number, enabled: readonly boolean[], lastKey: LastReturnKey = 'done',
): { returnKeyType: 'next' | LastReturnKey; next: number | null; submits: boolean } {
  const next = nextFieldIndex(index, enabled);
  return next === null
    ? { returnKeyType: lastKey, next: null, submits: true }
    : { returnKeyType: 'next', next, submits: false };
}
