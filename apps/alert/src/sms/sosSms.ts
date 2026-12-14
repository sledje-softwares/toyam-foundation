// SOS SMS received by this phone (docs/26-sos.md decision 11). The JS copy of the native parser
// (modules/toyam-alarm SosSmsParser.kt), itself a port of the server's parseSosSms / normaliseIndianPhone
// (supabase/functions/_shared/sos/sms.ts). sosSms.test.ts runs the server parser on the same examples, so the three
// stay equal: change them together. The alert screen reads the SMS text with it (location, battery). Pure.
//
//   TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z
//             short id  lat,lon (or nofix) accuracy m, battery %, fix time UTC HHMM + Z

export interface SmsLocation {
  lat: number;
  lon: number;
  accuracy_m?: number;
  battery_pct?: number;
  /** ISO time: the fix time from the body, or the SMS receive time when the body has none. */
  recorded_at: string;
}

/** Same shape as the server's ParsedSosSms. */
export interface ParsedSosSms {
  isSos: boolean;
  shortId: string | null;
  noFix: boolean;
  location: SmsLocation | null;
  battery_pct: number | null;
}

const PREFIX = /^toyam sos(?: |$)/i;

/** The text counts as an SOS SMS (SmsReceiver's test): after collapsing spaces and trimming, starts with TOYAM SOS. */
export function isSosSms(text: string | null | undefined): boolean {
  return typeof text === 'string' && PREFIX.test(text.replace(/\s+/g, ' ').trim());
}

/** The most recent HH:MM UTC at or before receivedAt (10 minutes of clock skew allowed), within 24 h. */
export function resolveFixTime(hh: number, mm: number, receivedAt: Date): Date {
  const c = new Date(Date.UTC(receivedAt.getUTCFullYear(), receivedAt.getUTCMonth(), receivedAt.getUTCDate(), hh, mm));
  if (c.getTime() > receivedAt.getTime() + 10 * 60_000) c.setTime(c.getTime() - 24 * 3_600_000);
  return c;
}

export function parseSosSms(text: string, receivedAt: Date): ParsedSosSms {
  const none: ParsedSosSms = { isSos: false, shortId: null, noFix: false, location: null, battery_pct: null };
  if (typeof text !== 'string') return none;
  const t = text.replace(/\s+/g, ' ').trim();
  if (!PREFIX.test(t)) return none;
  const out: ParsedSosSms = { ...none, isSos: true };
  const tokens = t.slice('toyam sos'.length).replace(/\s*,\s*/g, ',').split(' ').filter(Boolean).map((x) => x.toLowerCase());
  if (tokens.length > 0 && /^[0-9a-f]{8}$/.test(tokens[0]!)) out.shortId = tokens.shift()!;

  let lat: number | null = null;
  let lon: number | null = null;
  let accuracy: number | null = null;
  let fixAt: Date | null = null;
  for (const tok of tokens) {
    let m: RegExpExecArray | null;
    if (tok === 'nofix') {
      out.noFix = true;
    } else if (lat === null && (m = /^(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(tok))) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a >= -90 && a <= 90 && b >= -180 && b <= 180) {
        lat = a;
        lon = b;
      }
    } else if ((m = /^a(\d{1,6}(?:\.\d+)?)m?$/.exec(tok))) {
      accuracy = Number(m[1]);
    } else if ((m = /^b(\d{1,3})%?$/.exec(tok))) {
      const n = Number(m[1]);
      if (n <= 100) out.battery_pct = n;
    } else if ((m = /^t(\d{2})(\d{2})z?$/.exec(tok))) {
      const hh = Number(m[1]);
      const mm = Number(m[2]);
      if (hh <= 23 && mm <= 59) fixAt = resolveFixTime(hh, mm, receivedAt);
    }
  }
  if (!out.noFix && lat !== null && lon !== null) {
    const loc: SmsLocation = { lat, lon, recorded_at: (fixAt ?? receivedAt).toISOString() };
    if (accuracy !== null) loc.accuracy_m = accuracy;
    if (out.battery_pct !== null) loc.battery_pct = out.battery_pct;
    out.location = loc;
  }
  return out;
}

/** E.164 of a phone number, or null (the server's normaliseIndianPhone; used to match the sender to the FE list). */
export function normalisePhone(phone: string | null | undefined): string | null {
  if (typeof phone !== 'string') return null;
  const s = phone.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  if (/^00[1-9]\d{7,14}$/.test(s)) return `+${s.slice(2)}`;
  if (/^0[1-9]\d{9}$/.test(s)) return `+91${s.slice(1)}`;
  if (/^[1-9]\d{9}$/.test(s)) return `+91${s}`;
  if (/^91[1-9]\d{9}$/.test(s)) return `+${s}`;
  return null;
}

// ------------------------------------------------------------------ ring ids

export const SMS_RING_PREFIX = 'sms:';

/** "sms:7f3a9c2e": the ring id of an SOS SMS until the server links it to its SOS id. */
export function smsRingId(shortId: string): string {
  return `${SMS_RING_PREFIX}${shortId.toLowerCase()}`;
}

export function isSmsRingId(id: string | null | undefined): boolean {
  return typeof id === 'string' && /^sms:[0-9a-f]{8}$/.test(id);
}

/** The short id of an "sms:" ring id, or null. */
export function shortOfRingId(id: string | null | undefined): string | null {
  return isSmsRingId(id) ? id!.slice(SMS_RING_PREFIX.length) : null;
}

/**
 * The local short id of an SMS without one in its text: first 8 hex of SHA-256("<normalised from>|<body>|<received
 * minute, epoch ms>"). Same rule as SosSmsParser.localShortId (only documented and tested here: the phone computes it
 * natively). `digest` = SHA-256 of the text's UTF-8 bytes.
 */
export async function localShortId(
  parsed: ParsedSosSms, from: string, body: string, receivedAtMs: number,
  digest: (utf8Text: string) => Promise<ArrayBuffer>,
): Promise<string> {
  if (parsed.shortId) return parsed.shortId;
  const minute = Math.floor(receivedAtMs / 60_000) * 60_000;
  const sender = normalisePhone(from) ?? from.trim();
  const h = new Uint8Array(await digest(`${sender}|${body}|${minute}`));
  return Array.from(h.slice(0, 4), (x) => x.toString(16).padStart(2, '0')).join('');
}
