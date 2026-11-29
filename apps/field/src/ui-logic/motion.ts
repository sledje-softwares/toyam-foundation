// Motion tokens and the reduce-motion mapping. Pure (no React Native), so the mapping is unit tested;
// the Easing curves live in src/ui/motion.tsx.

/** Durations in ms. Short on purpose: operators are busy and phones are mid-range. */
export const duration = {
  instant: 0,
  /** press feedback */
  fast: 100,
  /** fades, small moves */
  base: 180,
  /** sheets and screen-level moves */
  slow: 260,
  /** snackbar in / out */
  toast: 200,
  /** one skeleton shimmer sweep */
  shimmer: 1200,
} as const;

export type DurationToken = keyof typeof duration;

/** Press feedback: scale and opacity at press-in. */
export const press = { scale: 0.97, opacity: 0.85 } as const;

/** Distance (dp) a SlideUp / list item travels on mount. */
export const enterDistance = 16;

/** Stagger cap for list enter animations: never delay an item by more than this (ms). */
export const maxStagger = 240;

/** Duration to use for a token or raw ms: 0 when reduce motion is on, so every animation becomes instant. */
export function motionDuration(d: DurationToken | number, reduced: boolean): number {
  if (reduced) return 0;
  const ms = typeof d === 'number' ? d : duration[d];
  return Math.max(0, Math.round(ms));
}

/** Start offset for a mount animation: no movement when reduce motion is on. */
export const enterOffset = (reduced: boolean, distance: number = enterDistance): number => (reduced ? 0 : distance);

/** Per-item delay for staggered list entries (index 0 = first new item); 0 when reduced. */
export function staggerDelay(index: number, reduced: boolean, step = 40): number {
  if (reduced || index <= 0) return 0;
  return Math.min(maxStagger, index * step);
}

/** Keys in `keys` not yet in `seen` (in list order): the items that should play an enter animation. */
export function diffNewKeys(seen: ReadonlySet<string>, keys: readonly string[]): string[] {
  return keys.filter((k) => !seen.has(k));
}
