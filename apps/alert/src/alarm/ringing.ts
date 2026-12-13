// The native alarm's ringing state as JS sees it (getRinging / onRinging). Pure.

export interface RingingState {
  /** SOS ids open on this phone (ringing, or quiet after the 30-minute cap), newest first */
  ringing: string[];
  /** of those, the ones whose sound is off (no server answer for 30 min) */
  quiet: string[];
  /** a Test ring is playing */
  test: boolean;
}

export const NOT_RINGING: RingingState = { ringing: [], quiet: [], test: false };

export function parseRinging(v: unknown): RingingState {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const ids = (x: unknown) => (Array.isArray(x) ? x.filter((i): i is string => typeof i === 'string') : []);
  return { ringing: ids(r.ringing), quiet: ids(r.quiet), test: r.test === true };
}
