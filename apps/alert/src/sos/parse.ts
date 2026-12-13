// Reading server answers into ./types (migration 20261213100000_sos.sql): active_sos() / sos_history() rows
// {sos_id, profile_id, fe_name, fe_phone, raised_at, battery_pct, acknowledged_at, acknowledged_by_name, ack_note,
// locations: [{id (bigint), source, recorded_at, lat, lon, accuracy_m, mocked, battery_pct}]}, the acknowledge_sos()
// status object, register_alert_device() {device_id, secret} and plain table rows (sos_alerts + profiles). Tolerant:
// the obvious alternative names are accepted too (id | sos_id, full_name | fe_name, phone | fe_phone, embedded fe /
// acker). Anything unreadable is dropped, never thrown. Pure: tested in parse.test.ts.
import type { Sos, SosLocation } from './types';

type Row = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRow(v: unknown): v is Row {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown, max = 500): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function first(r: Row, ...keys: string[]): unknown {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null) return r[k];
  return null;
}

/** a row id as text: uuid strings and bigint ids (sos_locations.id is a number) */
function idText(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return str(v, 64);
}

function isoTime(v: unknown): string | null {
  const s = str(v, 64);
  return s && !Number.isNaN(Date.parse(s)) ? s : null;
}

/** A jsonb answer may come as an object, a one-row array (returns table / setof) or a JSON string. */
export function unwrap(v: unknown): unknown {
  if (typeof v === 'string') {
    try {
      return unwrap(JSON.parse(v));
    } catch {
      return v;
    }
  }
  return v;
}

export function rows(v: unknown): Row[] {
  const u = unwrap(v);
  if (Array.isArray(u)) return u.filter(isRow);
  if (isRow(u)) {
    for (const k of ['sos', 'open', 'alerts', 'rows', 'data']) {
      const inner = u[k];
      if (Array.isArray(inner)) return inner.filter(isRow);
    }
    return [u];
  }
  return [];
}

export function parseLocation(v: unknown, i = 0): SosLocation | null {
  if (!isRow(v)) return null;
  const lat = num(v.lat);
  const lon = num(v.lon ?? v.lng);
  if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const recordedAt = isoTime(first(v, 'recorded_at', 'received_at'));
  if (!recordedAt) return null;
  const acc = num(v.accuracy_m);
  const battery = num(v.battery_pct);
  return {
    key: idText(first(v, 'id', 'client_point_id')) ?? `${recordedAt}-${i}`,
    recordedAt,
    lat,
    lon,
    accuracyM: acc !== null && acc >= 0 ? acc : null,
    mocked: v.mocked === true,
    batteryPct: battery !== null && battery >= 0 && battery <= 100 ? Math.round(battery) : null,
    source: str(v.source, 20),
  };
}

/** newest first, duplicates (same key) once */
export function sortLocations(list: SosLocation[]): SosLocation[] {
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))
    .filter((l) => (seen.has(l.key) ? false : (seen.add(l.key), true)));
}

export function parseSos(v: unknown, extraLocations: unknown[] = []): Sos | null {
  if (!isRow(v)) return null;
  const id = str(first(v, 'sos_id', 'id'), 64);
  if (!id || !UUID.test(id)) return null;
  const raisedAt = isoTime(first(v, 'raised_at', 'received_at'));
  if (!raisedAt) return null;
  const fe = isRow(v.fe) ? v.fe : isRow(v.profile) ? v.profile : {};
  const acker = isRow(v.acker) ? v.acker : {};
  const locs = unwrap(first(v, 'locations', 'latest_locations'));
  const list = [...(Array.isArray(locs) ? locs : []), ...extraLocations]
    .map((l, i) => parseLocation(l, i))
    .filter((l): l is SosLocation => l !== null);
  const battery = num(v.battery_pct);
  return {
    id: id.toLowerCase(),
    profileId: str(v.profile_id, 64),
    feName: str(first(v, 'fe_name', 'full_name') ?? fe.full_name, 120) ?? 'Field operator',
    fePhone: str(first(v, 'fe_phone', 'phone') ?? fe.phone, 30),
    raisedAt,
    batteryPct: battery !== null && battery >= 0 && battery <= 100 ? Math.round(battery) : null,
    acknowledgedAt: isoTime(v.acknowledged_at),
    acknowledgedByName: str(first(v, 'acknowledged_by_name', 'acker_name') ?? acker.full_name, 120),
    ackNote: str(v.ack_note, 500),
    locations: sortLocations(list),
  };
}

/** active_sos() / a list of alerts: newest first */
export function parseSosList(v: unknown): Sos[] {
  return rows(v)
    .map((r) => parseSos(r))
    .filter((s): s is Sos => s !== null)
    .sort((a, b) => Date.parse(b.raisedAt) - Date.parse(a.raisedAt));
}

/** register_alert_device() → { device_id, secret } */
export function parseRegistration(v: unknown): { deviceId: string; secret: string } | null {
  const r = rows(v)[0];
  if (!r) return null;
  const deviceId = str(first(r, 'device_id', 'id'), 64);
  const secret = str(r.secret, 512);
  return deviceId && UUID.test(deviceId) && secret ? { deviceId, secret } : null;
}
