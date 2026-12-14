// SOS SMS on this phone (docs/26-sos.md decision 11): the native queue as JS sees it (getSmsAlerts), the FE list
// handed to native (sos_sms_senders()), which acknowledgements still have to go to the server, and the view model of
// the SMS-only alert screen (an SMS the server has not linked to its SOS yet). Pure: tested in alerts.test.ts.
import { canAcknowledge, type Role } from '../lib/roles';
import { ago, dayClock } from '../lib/time';
import { firstName, telUrl } from '../sos/payload';
import type { SosLocation } from '../sos/types';
import { locationRow, OFFICE_WAIT_TEXT, type LocationRow } from '../sos/view';
import { parseSosSms } from './sosSms';

export interface SmsAlert {
  /** "sms:7f3a9c2e" */
  ringId: string;
  shortId: string;
  /** the sender as the SMS gave it */
  from: string;
  body: string;
  /** SMS time, epoch ms */
  receivedAt: number;
  /** when this phone got it, epoch ms */
  arrivedAt: number;
  feName: string | null;
  profileId: string | null;
  /** the sender is not (exactly one) FE in the cached list */
  unknownSender: boolean;
  /** the server SOS it was linked to */
  sosId: string | null;
  forwardedAt: number | null;
  /** answer of alert-device "sms": raised | joined | unknown_sender | ambiguous_sender | rate_limited | not_sos | … */
  outcome: string | null;
  /** the server says acknowledged */
  acknowledged: boolean;
  /** acknowledged on this phone (offline), to be sent */
  ackQueued: boolean;
  ackNote: string | null;
  ackLocalAt: number | null;
  ackSentAt: number | null;
}

export interface SmsSender {
  profile_id: string;
  fe_name: string;
  e164: string;
}

const E164 = /^\+[1-9]\d{7,14}$/;
const SHORT = /^[0-9a-f]{8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The native list (newest first); unreadable entries dropped. */
export function parseSmsAlerts(raw: unknown): SmsAlert[] {
  if (!Array.isArray(raw)) return [];
  const out: SmsAlert[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const shortId = str(o.shortId);
    const receivedAt = num(o.receivedAt);
    if (!shortId || !SHORT.test(shortId) || receivedAt === null) continue;
    const sosId = str(o.sosId);
    out.push({
      ringId: `sms:${shortId}`,
      shortId,
      from: str(o.from) ?? '',
      body: typeof o.body === 'string' ? o.body : '',
      receivedAt,
      arrivedAt: num(o.arrivedAt) ?? receivedAt,
      feName: str(o.feName),
      profileId: str(o.profileId),
      unknownSender: o.unknownSender === true,
      sosId: sosId && UUID.test(sosId) ? sosId.toLowerCase() : null,
      forwardedAt: num(o.forwardedAt),
      outcome: str(o.outcome),
      acknowledged: o.acknowledged === true,
      ackQueued: o.ackQueued === true,
      ackNote: str(o.ackNote),
      ackLocalAt: num(o.ackLocalAt),
      ackSentAt: num(o.ackSentAt),
    });
  }
  return out.sort((a, b) => b.arrivedAt - a.arrivedAt);
}

/** Rows of sos_sms_senders() → what the native lookup keeps (valid E.164 only). */
export function parseSenders(data: unknown): SmsSender[] | null {
  if (!Array.isArray(data)) return null;
  return data
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .map((r) => ({ profile_id: str(r.profile_id) ?? '', fe_name: str(r.fe_name) ?? '', e164: str(r.e164) ?? '' }))
    .filter((r) => E164.test(r.e164));
}

/** The FE list is read again after this long (and on every app start / foreground when online). */
export const SENDERS_REFRESH_MS = 10 * 60_000;

/** SMS alerts shown on Home: not linked to a server SOS yet, nobody answered, from the last 24 h. */
export function openSmsAlerts(alerts: readonly SmsAlert[], now: number): SmsAlert[] {
  return alerts.filter((a) => a.sosId === null && !a.acknowledged && !a.ackQueued && now - a.arrivedAt < 24 * 3_600_000);
}

/** Acknowledgements made on this phone offline that still have to go to the server. */
export function acksToSend(alerts: readonly SmsAlert[]): SmsAlert[] {
  return alerts.filter((a) => a.ackQueued && a.ackSentAt === null);
}

/** Outcomes of alert-device "sms" that raise nothing on the server (no sos_id): nothing to acknowledge there. */
export const NOT_RAISED_OUTCOMES: readonly string[] = ['unknown_sender', 'ambiguous_sender', 'not_sos', 'rate_limited', 'invalid'];

/**
 * What to do with one queued acknowledgement once online: the SMS was forwarded and linked → acknowledge that SOS;
 * forwarded but the server raised nothing → just mark it sent (nothing to acknowledge); not forwarded yet → forward first.
 */
export function ackPlan(a: SmsAlert): { kind: 'acknowledge'; sosId: string } | { kind: 'forward' } | { kind: 'drop' } {
  if (a.sosId) return { kind: 'acknowledge', sosId: a.sosId };
  if (a.forwardedAt !== null) return { kind: 'drop' };
  return { kind: 'forward' };
}

export const UNKNOWN_SENDER_TEXT = 'Unknown sender · check before acting';
export const NOT_CONFIRMED_TEXT = 'Not yet confirmed by the server';
export const SMS_NO_LOCATION_TEXT = 'No location in the SMS. Their phone had no fix when it sent it.';

export type SmsBottom =
  | { kind: 'acknowledge' }
  | { kind: 'office'; text: string }
  | { kind: 'acknowledged'; text: string; note: string | null; sync: string };

export interface SmsAlertView {
  id: string;
  /** "SOS · Feroz Khan" or "SOS · Unknown sender · check before acting" */
  title: string;
  unknownSender: boolean;
  /** "Received by SMS 10:41 · 3 min ago" */
  received: string;
  /** "From +91 99999 00001" (the sender as the SMS gave it) */
  sender: string;
  call: { label: string; url: string } | null;
  /** the one location in the SMS */
  location: LocationRow | null;
  noLocation: string | null;
  battery: string | null;
  /** "Not yet confirmed by the server" / why the server did not raise it / null once linked */
  server: string | null;
  bottom: SmsBottom;
}

function serverLine(a: SmsAlert): string | null {
  if (a.sosId) return null;
  if (a.forwardedAt === null) return NOT_CONFIRMED_TEXT;
  switch (a.outcome) {
    case 'unknown_sender':
      return 'The server does not know this number: no other phone rings.';
    case 'ambiguous_sender':
      return 'Several field operators have this number: no other phone rings.';
    case 'rate_limited':
      return 'Too many SMS from this number: the server did not raise it.';
    default:
      return NOT_CONFIRMED_TEXT;
  }
}

export function smsAlertView(a: SmsAlert, role: Role | null, now: Date = new Date()): SmsAlertView {
  const receivedIso = new Date(a.receivedAt).toISOString();
  const parsed = parseSosSms(a.body, new Date(a.receivedAt));
  const loc = parsed.location;
  const name = a.unknownSender ? null : a.feName;
  const tel = telUrl(a.from);
  let location: LocationRow | null = null;
  if (loc) {
    const l: SosLocation = {
      key: `sms-${a.shortId}`, recordedAt: loc.recorded_at, lat: loc.lat, lon: loc.lon,
      accuracyM: loc.accuracy_m ?? null, mocked: false, batteryPct: loc.battery_pct ?? null, source: 'sms',
    };
    location = { ...locationRow(l, true, now), label: 'From the SMS' };
  }
  let bottom: SmsBottom;
  if (a.ackQueued || a.acknowledged) {
    const at = a.ackLocalAt !== null ? dayClock(new Date(a.ackLocalAt).toISOString(), now) : '';
    bottom = {
      kind: 'acknowledged',
      text: a.ackQueued ? (at ? `Acknowledged on this phone at ${at}` : 'Acknowledged on this phone') : 'Acknowledged',
      note: a.ackNote,
      sync: a.ackQueued && a.ackSentAt === null ? 'Will be sent to the office when this phone is online.' : 'Sent to the office.',
    };
  } else if (canAcknowledge(role)) {
    bottom = { kind: 'acknowledge' };
  } else {
    bottom = { kind: 'office', text: OFFICE_WAIT_TEXT };
  }
  return {
    id: a.ringId,
    title: `SOS · ${name ?? UNKNOWN_SENDER_TEXT}`,
    unknownSender: !name,
    received: ['Received by SMS ' + dayClock(receivedIso, now), ago(receivedIso, now)].filter(Boolean).join(' · '),
    sender: a.from ? `From ${a.from}` : '',
    call: tel ? { label: name ? `Call ${firstName(name)}` : 'Call the sender', url: tel } : null,
    location,
    noLocation: loc ? null : SMS_NO_LOCATION_TEXT,
    battery: parsed.battery_pct === null ? null : `Battery ${parsed.battery_pct} %`,
    server: serverLine(a),
    bottom,
  };
}

/** Home banner line for an SMS-only alert. */
export function smsBannerText(a: SmsAlert, now: Date = new Date()): { title: string; line: string } {
  const name = a.unknownSender ? UNKNOWN_SENDER_TEXT : a.feName ?? 'Field operator';
  return {
    title: `SOS · ${name}`,
    line: `Received by SMS ${dayClock(new Date(a.receivedAt).toISOString(), now)} · ${NOT_CONFIRMED_TEXT.toLowerCase()}`,
  };
}
