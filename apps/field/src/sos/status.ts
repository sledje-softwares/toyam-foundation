// D90 what the FE sees about their SOS (docs/26-sos.md "Notification bar" step 5, "In-app"): one phase, its words and
// tone, for the SOS screen, the case-list banner and (mirrored word for word in Kotlin, SosNotifications.kt) the "SOS"
// status notification. Pure: no React Native imports.
import { dutyTime } from '../trail/status';
import type { SmsBackup, SosSnapshot } from './types';

/** Not confirmed by the server after this long → the SMS goes (decision 9). */
export const CONFIRM_WAIT_MS = 20_000;

export type SosPhase = 'sending' | 'sent' | 'sms_sent' | 'not_sent' | 'acknowledged';

/**
 * - acknowledged: an orchestrator answered (final).
 * - sent: the server confirmed it: the office phones are ringing.
 * - sms_sent: not confirmed over the internet, but an SMS left the phone.
 * - sending: the first 20 s (or an SMS on its way).
 * - not_sent: nothing got through yet (no network, or 20 s passed and no SMS went).
 * `online` false = the phone has no network at all (skips the 20 s wait).
 */
export function sosPhase(s: SosSnapshot, now: number, online: boolean | null): SosPhase {
  if (s.acknowledgedAt !== null) return 'acknowledged';
  if (s.confirmedAt !== null) return 'sent';
  if (s.smsSentAt !== null) return 'sms_sent';
  if (s.smsInFlight) return 'sending';
  if (online !== false && now - s.raisedAt < CONFIRM_WAIT_MS) return 'sending';
  return 'not_sent';
}

/** Open = the office has not acknowledged it yet (the banner shows, ticks every minute). */
export const sosIsOpen = (s: SosSnapshot | null): boolean => !!s && s.acknowledgedAt === null;

export interface SosView {
  phase: SosPhase;
  /** red while open, green once acknowledged */
  tone: 'alert' | 'done';
  title: string;
  body: string;
  /** "Sent 10:41" / "Sent 10:41 · Acknowledged 10:45" */
  time: string;
  a11y: string;
}

/** The words (same in the Kotlin notification). */
export function sosTexts(phase: SosPhase, s: Pick<SosSnapshot, 'acknowledgedByName' | 'ackNote' | 'smsBackup'>): { title: string; body: string } {
  switch (phase) {
    case 'acknowledged': {
      const name = s.acknowledgedByName?.trim();
      const note = s.ackNote?.trim();
      return { title: name ? `SOS acknowledged by ${name}` : 'SOS acknowledged', body: note || 'The office has your SOS.' };
    }
    case 'sent':
      return { title: 'SOS sent · office phones are ringing', body: 'Waiting for an orchestrator' };
    case 'sms_sent':
      return { title: 'SOS sent by SMS', body: 'Trying the internet too' };
    case 'sending':
      return { title: 'Sending SOS…', body: 'Trying to reach the office' };
    case 'not_sent':
      return { title: 'SOS not sent yet · no signal', body: s.smsBackup === 'on' ? 'Trying again' : 'Trying again · SMS backup off' };
  }
}

export function sosView(s: SosSnapshot, now: number, online: boolean | null): SosView {
  const phase = sosPhase(s, now, online);
  const { title, body } = sosTexts(phase, s);
  const sent = `Sent ${dutyTime(s.raisedAt, now)}`;
  const time = s.acknowledgedAt !== null ? `${sent} · Acknowledged ${dutyTime(s.acknowledgedAt, now)}` : sent;
  return { phase, tone: phase === 'acknowledged' ? 'done' : 'alert', title, body, time, a11y: `${title}. ${body}. ${time}.` };
}

/** The confirm screen's hint when the SMS backup cannot work (only when an SOS number is set: otherwise it is off by design). */
export function smsBackupHint(backup: SmsBackup): string | null {
  return backup === 'no_permission' ? 'SMS backup off · allow SMS in Settings so the SOS also goes without internet.' : null;
}

/** Start duty: SMS permission refused (decision 9: the SOS still works over the internet). */
export const SMS_OFF_WARNING = 'SMS backup off. SOS works only with internet.';

export const SOS_CONFIRM = {
  title: 'Send SOS to the office?',
  body: 'All office phones will ring until an orchestrator answers. Your location is shared.',
  send: 'Send SOS',
  cancel: 'Cancel',
} as const;

// ------------------------------------------------------------------ bridge parsing

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const time = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
};
const BACKUPS: readonly SmsBackup[] = ['on', 'no_number', 'no_permission', 'unavailable'];

/**
 * The native `getSosStatus()` map (modules/toyam-trail SosSender.status) → snapshot, or null when the phone holds no
 * SOS. `acknowledgedAt` may come as the server's ISO text.
 */
export function parseNativeSos(raw: unknown): SosSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const clientSosId = str(r.clientSosId);
  const raisedAt = num(r.raisedAt);
  if (r.exists !== true || !clientSosId || raisedAt === null) return null;
  return {
    clientSosId,
    sosId: str(r.sosId),
    raisedAt,
    confirmedAt: num(r.confirmedAt),
    acknowledgedAt: time(r.acknowledgedAt),
    acknowledgedByName: str(r.acknowledgedByName),
    ackNote: str(r.ackNote),
    smsCount: Math.max(0, Math.floor(num(r.smsCount) ?? 0)),
    smsSentAt: num(r.smsSentAt),
    smsInFlight: r.smsInFlight === true,
    smsBackup: BACKUPS.includes(r.smsBackup as SmsBackup) ? (r.smsBackup as SmsBackup) : 'unavailable',
    lastFixAt: num(r.lastFixAt),
    blocked: r.blocked === 'unauthorized' || r.blocked === 'forbidden' ? r.blocked : null,
    via: 'native',
  };
}

/**
 * Which SOS the screen shows when both paths know one: an open one first (the native one when both are open), then
 * the most recent.
 */
export function pickSos(native: SosSnapshot | null, app: SosSnapshot | null): SosSnapshot | null {
  if (!native) return app;
  if (!app) return native;
  if (sosIsOpen(native) !== sosIsOpen(app)) return sosIsOpen(native) ? native : app;
  if (sosIsOpen(native)) return native;
  return native.raisedAt >= app.raisedAt ? native : app;
}

/** An acknowledged SOS stays on the screen / in state this long, then the phone forgets it (a new one can be sent anyway). */
export const KEEP_ACKNOWLEDGED_MS = 12 * 60 * 60_000;
