// FCM data message of an SOS (docs/26 sos-dispatch): every value is a string. Mirror of the Kotlin SosPayload.fromMap
// (modules/toyam-alarm), so the rules are tested here. Plus the two links the alert screen opens. Pure.
import type { Sos, SosPayload } from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function text(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}

/** null unless sos_id is a uuid; lat / lon only as a valid pair */
export function parsePayload(data: Record<string, unknown> | null | undefined): SosPayload | null {
  if (!data) return null;
  const id = typeof data.sos_id === 'string' ? data.sos_id.trim() : '';
  if (!UUID.test(id)) return null;
  let lat = num(data.lat);
  let lon = num(data.lon);
  if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    lat = null;
    lon = null;
  }
  const acc = num(data.accuracy_m);
  const type = data.type === 'sos_ring' || data.type === 'sos_stop' ? data.type : null;
  return {
    type,
    sosId: id.toLowerCase(),
    feName: text(data.fe_name, 120),
    raisedAt: text(data.raised_at, 40),
    lat,
    lon,
    accuracyM: acc !== null && acc >= 0 ? acc : null,
  };
}

/** The payload the app gives the native ring() for an open SOS it saw itself (same string shape as a push). */
export function payloadForRing(s: Sos): Record<string, string> {
  const latest = s.locations[0];
  const out: Record<string, string> = { sos_id: s.id, fe_name: s.feName, raised_at: s.raisedAt };
  if (latest) {
    out.lat = String(latest.lat);
    out.lon = String(latest.lon);
    if (latest.accuracyM !== null) out.accuracy_m = String(latest.accuracyM);
  }
  return out;
}

/** https://www.google.com/maps?q=<lat>,<lon> (docs/26 decision 6) */
export function mapsUrl(lat: number, lon: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lon.toFixed(6)}`;
}

/** tel: link, digits and a leading + only; null when there is no usable number */
export function telUrl(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const clean = phone.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
  return clean.replace(/\D/g, '').length >= 6 ? `tel:${clean}` : null;
}

/** "Feroz" from "Feroz Khan" (Call button) */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}
