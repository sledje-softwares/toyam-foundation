// Home opens the alert screen by itself while an SOS rings (the app opened from its icon, or Android did not show the
// full-screen alert): the Acknowledge button must never be a search away. Once per SOS until the app goes to the
// background, so closing the alert with × does not bring it straight back. Pure state: tested in autoOpen.test.ts.

export class AutoOpen {
  private seen = new Set<string>();

  /** an alert screen showed this SOS */
  markSeen(id: string): void {
    this.seen.add(id.toLowerCase());
  }

  /** the app went to the background: next time it opens, show the alert again */
  reset(): void {
    this.seen.clear();
  }

  /** the newest ringing SOS not shown yet, or null (one already shown and still ringing does not hide a newer one) */
  next(ringing: readonly string[]): string | null {
    return ringing.find((id) => !this.seen.has(id.toLowerCase())) ?? null;
  }
}

export const autoOpen = new AutoOpen();
