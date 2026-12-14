// What the open app tells the native alarm after reading the server (active_sos()): ring the open SOS this phone is
// not ringing yet (a push may be late or Firebase missing), and stop the ones the server no longer lists as open (the
// stop push may be lost). Same rule as the native 20-second poll. Only call with a list that was read successfully:
// an empty list from a failed read would stop every ring. Pure: tested in reconcile.test.ts.
import { isSmsRingId } from '../sms/sosSms';
import type { Sos } from './types';

export function reconcile(
  ringing: readonly string[],
  open: readonly Sos[],
): { toRing: Sos[]; toStop: string[] } {
  const openIds = new Set(open.filter((s) => s.acknowledgedAt === null).map((s) => s.id));
  const ringingSet = new Set(ringing.map((id) => id.toLowerCase()));
  return {
    toRing: open.filter((s) => s.acknowledgedAt === null && !ringingSet.has(s.id)),
    // an "sms:<short id>" ring (decision 11) is unknown to the server by that id: only a link or an acknowledgement
    // (native) stops it
    toStop: [...ringingSet].filter((id) => !openIds.has(id) && !isSmsRingId(id)),
  };
}

/** ids that started ringing since the last state (the app opens the alert screen for the newest one) */
export function newlyRinging(before: readonly string[], now: readonly string[]): string[] {
  const b = new Set(before);
  return now.filter((id) => !b.has(id));
}
