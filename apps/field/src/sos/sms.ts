// D90 SOS by SMS (docs/26-sos.md decision 9, "SMS body"): the body the phone sends when the internet path is not
// confirmed within 20 s or there is no network. Mirrors the server parser parseSosSms
// (supabase/functions/_shared/sos/sms.ts) and is written the same way by the Kotlin sender
// (modules/toyam-trail SosSms.kt `body()`); src/sos/sos.test.ts checks both against the server's parser and its
// examples. Pure.
//
//   TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z
//             short id  lat,lon (5 decimals; "nofix" when none)  accuracy m  battery %  fix time UTC HHMM + Z
//
// One GSM-7 part only (≤ 160 characters, plain ASCII letters, digits, space, comma, dot, minus): never divided.

export const SMS_MAX_CHARS = 160;

/** Characters the body uses: all in the GSM-7 basic set (one septet each), so 160 of them fit one SMS part. */
const ONE_PART_SAFE = /^[A-Za-z0-9 ,.-]*$/;

/** The SOS short id: first 8 hex of client_sos_id, lower case (the server joins the SMS and the internet raise on it). */
export function sosShortId(clientSosId: string): string {
  return clientSosId.replace(/[^0-9a-f]/gi, '').slice(0, 8).toLowerCase();
}

export interface SmsFix {
  lat: number;
  lon: number;
  accuracy_m?: number | null;
  /** fix time, epoch ms */
  at?: number | null;
}

const two = (n: number) => String(n).padStart(2, '0');

/** True when the text is sent as one GSM-7 part (no Unicode, ≤ 160 characters). */
export function fitsOneSmsPart(text: string): boolean {
  return text.length <= SMS_MAX_CHARS && ONE_PART_SAFE.test(text);
}

/**
 * The SMS body. Optional parts are left out when unknown; if the text were ever too long for one part (it cannot be
 * with these fields: at most ~60 characters) the optional parts are dropped from the end.
 */
export function sosSmsBody(p: { clientSosId: string; fix?: SmsFix | null; batteryPct?: number | null }): string {
  const head = ['TOYAM SOS', sosShortId(p.clientSosId)];
  const fix = p.fix && Number.isFinite(p.fix.lat) && Number.isFinite(p.fix.lon)
    && Math.abs(p.fix.lat) <= 90 && Math.abs(p.fix.lon) <= 180 ? p.fix : null;
  head.push(fix ? `${fix.lat.toFixed(5)},${fix.lon.toFixed(5)}` : 'nofix');
  const optional: string[] = [];
  if (fix && typeof fix.accuracy_m === 'number' && Number.isFinite(fix.accuracy_m) && fix.accuracy_m >= 0) {
    optional.push(`a${Math.round(fix.accuracy_m)}`);
  }
  if (typeof p.batteryPct === 'number' && Number.isFinite(p.batteryPct) && p.batteryPct >= 0 && p.batteryPct <= 100) {
    optional.push(`b${Math.round(p.batteryPct)}`);
  }
  if (fix && typeof fix.at === 'number' && Number.isFinite(fix.at)) {
    const d = new Date(fix.at);
    optional.push(`t${two(d.getUTCHours())}${two(d.getUTCMinutes())}Z`);
  }
  let parts = [...head, ...optional];
  while (!fitsOneSmsPart(parts.join(' ')) && parts.length > head.length) parts = parts.slice(0, -1);
  return parts.join(' ');
}
