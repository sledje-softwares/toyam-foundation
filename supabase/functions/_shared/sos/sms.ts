// SOS by SMS (D90 decision 9, docs/26-sos.md "SMS body"): phone-number normalisation, masking for logs, and the
// parser of the SMS the field app sends when the internet path fails:
//
//   TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z
//             short id  lat,lon (or nofix) accuracy m, battery %, fix time UTC HHMM + Z
//
// Tolerant: any case, extra spaces, "lat, lon" with a space, parts missing or in another order after the short id.
// Text that starts with TOYAM SOS always raises (without a location when the rest does not parse); anything else is
// not an SOS. No npm imports: runs in Deno and in Node's type stripping (tests: services/intake/test/sos-sms.test.ts).

/**
 * E.164 of a phone number, or null. Same rules as private.phone_e164() in SQL: spaces, dashes, dots and brackets
 * removed; "+…" / "00…" international; 10 digits (optionally after a leading 0) or 91 + 10 digits -> +91.
 */
export function normaliseIndianPhone(phone: string | null | undefined): string | null {
  if (typeof phone !== 'string') return null;
  const s = phone.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  if (/^00[1-9]\d{7,14}$/.test(s)) return `+${s.slice(2)}`;
  if (/^0[1-9]\d{9}$/.test(s)) return `+91${s.slice(1)}`;
  if (/^[1-9]\d{9}$/.test(s)) return `+91${s}`;
  if (/^91[1-9]\d{9}$/.test(s)) return `+${s}`;
  return null;
}

/** For logs: every character but the last 4 masked ("*********0001"); 4 characters or fewer fully masked. */
export function maskPhone(phone: string | null | undefined): string {
  const s = typeof phone === 'string' ? phone.replace(/\s/g, '') : '';
  if (s.length <= 4) return '*'.repeat(s.length);
  return '*'.repeat(s.length - 4) + s.slice(-4);
}

export interface SmsLocation {
  lat: number;
  lon: number;
  accuracy_m?: number;
  battery_pct?: number;
  /** ISO time: the fix time from the body, or the SMS receive time when the body has none. */
  recorded_at: string;
}

export interface ParsedSosSms {
  /** The text starts with TOYAM SOS. */
  isSos: boolean;
  /** 8 lower-case hex (first 8 hex of the phone's client_sos_id), or null. */
  shortId: string | null;
  /** The body said nofix. */
  noFix: boolean;
  location: SmsLocation | null;
  battery_pct: number | null;
}

const SOS_PREFIX = /^toyam sos(?: |$)/i;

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
  if (!SOS_PREFIX.test(t)) return none;
  const out: ParsedSosSms = { ...none, isSos: true };
  const tokens = t.slice('toyam sos'.length).replace(/\s*,\s*/g, ',').split(' ').filter(Boolean).map((x) => x.toLowerCase());
  if (tokens.length > 0 && /^[0-9a-f]{8}$/.test(tokens[0])) out.shortId = tokens.shift()!;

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

/** The body the field app sends (kept here so both sides share one definition; ≤ 160 GSM-7 characters). */
export function formatSosSms(p: { shortId: string; lat?: number | null; lon?: number | null; accuracy_m?: number | null; battery_pct?: number | null; fixAt?: Date | null }): string {
  const parts = ['TOYAM SOS', p.shortId.slice(0, 8).toLowerCase()];
  if (typeof p.lat === 'number' && typeof p.lon === 'number') parts.push(`${p.lat.toFixed(5)},${p.lon.toFixed(5)}`);
  else parts.push('nofix');
  if (typeof p.accuracy_m === 'number') parts.push(`a${Math.round(p.accuracy_m)}`);
  if (typeof p.battery_pct === 'number') parts.push(`b${Math.round(p.battery_pct)}`);
  if (p.fixAt) parts.push(`t${String(p.fixAt.getUTCHours()).padStart(2, '0')}${String(p.fixAt.getUTCMinutes()).padStart(2, '0')}Z`);
  return parts.join(' ');
}
