// The one sync line (pure): has everything reached the office? Derived from the outbox snapshot.
//   all sent → "Everything sent" (green) · offline → "3 waiting for signal" (amber) · online but queued →
//   "3 waiting to send" (amber) · sending → "Sending 2 of 5" (grey) · held → "1 not sent" (red).
// Counts are files; a text-only message counts as one. Held items (refused by the server, docs/11) are the only
// "not sent" state; the outbox never says "failed" (types.ts).
import { isPending, type OutboxItem } from '../outbox';

export type SyncKind = 'sent' | 'sending' | 'waiting' | 'offline' | 'failed';
export type SyncIcon = 'check' | 'upload' | 'clock' | 'wifi-off' | 'alert';

export interface StatusLineInput {
  online: boolean;
  items: readonly Pick<OutboxItem, 'state' | 'files'>[];
  /** files sent in the current run and its total, while sending (OutboxSnapshot.sending) */
  sending: { k: number; n: number } | null;
}

export interface StatusLineView {
  kind: SyncKind;
  /** chip / colour tone */
  tone: 'done' | 'needs' | 'late' | 'info';
  icon: SyncIcon;
  text: string;
  /** files (or text messages) still on the phone, held excluded */
  waiting: number;
  /** held: not sent, waiting for the office */
  failed: number;
  /** true when nothing is left on the phone */
  allSent: boolean;
}

const units = (it: Pick<OutboxItem, 'files'>) => Math.max(1, it.files.length);

export function statusLine(s: StatusLineInput): StatusLineView {
  let waiting = 0;
  let failed = 0;
  for (const it of s.items) {
    if (!isPending(it as OutboxItem)) continue;
    if (it.state === 'held') failed += units(it);
    else waiting += units(it);
  }
  const base = { waiting, failed, allSent: waiting === 0 && failed === 0 };
  if (failed > 0) {
    const more = waiting > 0 ? ` · ${waiting} waiting` : '';
    return { ...base, kind: 'failed', tone: 'late', icon: 'alert', text: `${failed} not sent${more}` };
  }
  if (waiting > 0 && !s.online) {
    return { ...base, kind: 'offline', tone: 'needs', icon: 'wifi-off', text: `${waiting} waiting for signal` };
  }
  if (waiting > 0 && s.sending && s.sending.n > 0) {
    const n = s.sending.n;
    const k = Math.min(Math.max(s.sending.k, 0), n);
    return { ...base, kind: 'sending', tone: 'info', icon: 'upload', text: `Sending ${k} of ${n}` };
  }
  if (waiting > 0) {
    return { ...base, kind: 'waiting', tone: 'needs', icon: 'clock', text: `${waiting} waiting to send` };
  }
  return { ...base, kind: 'sent', tone: 'done', icon: 'check', text: 'Everything sent' };
}

/** Nothing on the phone, but no signal: said once, quietly (D43 offline bar). */
export const NO_SIGNAL_LINE: StatusLineView = {
  kind: 'offline', tone: 'needs', icon: 'wifi-off', text: 'No signal · showing what is saved on this phone', waiting: 0, failed: 0, allSent: true,
};

/**
 * The sync card a screen shows, or null when there is nothing for the operator to do: everything sent and online is
 * said quietly elsewhere (the case list's summary line "1 case · everything sent"), never as a card. Waiting, failed
 * and offline states return their card (they need the operator).
 */
export function syncCard(v: StatusLineView, online: boolean): StatusLineView | null {
  if (!v.allSent) return v;
  return online ? null : NO_SIGNAL_LINE;
}
