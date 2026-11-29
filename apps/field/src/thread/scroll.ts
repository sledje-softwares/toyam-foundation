// "Jump to latest" for the inverted thread list (pure). In an inverted list offset 0 is the newest message
// (the bottom of the screen); the offset grows as the operator scrolls back in time.

/** Never less than this many dp away before the pill shows (a small nudge keeps the thread "at the bottom"). */
export const JUMP_MIN_PX = 240;

/** Away from the latest: further than half a screen (at least JUMP_MIN_PX). */
export function isAwayFromLatest(offsetY: number, viewportHeight: number): boolean {
  const threshold = Math.max(JUMP_MIN_PX, Math.round(viewportHeight * 0.5));
  return offsetY > threshold;
}

/**
 * Messages that arrived while the operator was scrolled up and are not their own (own sends jump to the latest
 * anyway). `seen` = row keys present when the operator left the latest.
 */
export function unseenCount(seen: ReadonlySet<string>, rows: readonly { key: string; mine: boolean; kind: string }[]): number {
  let n = 0;
  for (const r of rows) if (!seen.has(r.key) && !r.mine && r.kind !== 'system') n += 1;
  return n;
}

/** Pill text: "Jump to latest", or "3 new messages" while some arrived unseen. */
export function jumpLabel(unseen: number): string {
  if (unseen <= 0) return 'Jump to latest';
  return `${unseen} new ${unseen === 1 ? 'message' : 'messages'}`;
}
