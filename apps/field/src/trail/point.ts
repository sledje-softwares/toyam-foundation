// D89 point format (docs/25 "Point format"), mirrored from the server's per-point validation so the native writer
// (modules/toyam-trail TrailPoints.kt) and the edge function agree. Pure. The native service builds the points; these
// functions pin the contract in tests and let JS check what the native side reports.
import { END_REASONS, POINT_KINDS, type PointKind, type TrailPoint } from './types';

/** Up to 500 points per request, oldest first (spec "Queue and send"). */
export const MAX_POINTS_PER_REQUEST = 500;
/** The server skips points recorded more than 10 minutes in the future … */
export const MAX_FUTURE_MS = 10 * 60_000;
/** … or older than 30 days. */
export const MAX_AGE_MS = 30 * 24 * 60 * 60_000;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** ISO 8601 with milliseconds and an explicit offset (the native writer always uses ±hh:mm; Z is accepted too). */
const RECORDED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}:\d{2}|Z)$/;

const pad = (n: number, w = 2) => String(Math.abs(Math.trunc(n))).padStart(w, '0');

/**
 * "2026-12-11T10:40:02.123+05:30": device time with its offset. `offsetMinutes` east of UTC (India +330); the native
 * writer uses `SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX")` with the phone's zone, which gives the same text.
 */
export function formatRecordedAt(ms: number, offsetMinutes: number): string {
  const local = new Date(ms + offsetMinutes * 60_000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const off = Math.abs(offsetMinutes);
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}.${pad(local.getUTCMilliseconds(), 3)}${sign}${pad(Math.floor(off / 60))}:${pad(off % 60)}`;
}

export type PointProblem =
  | 'client_point_id' | 'kind' | 'recorded_at' | 'future' | 'too_old' | 'lat' | 'lon' | 'fix_without_location'
  | 'location_on_event' | 'accuracy_m' | 'mocked' | 'battery_pct' | 'end_reason';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Problems with one point, [] when the server will store it. Points with problems are still listed as accepted by the
 * server (skipped, counted as `rejected`), so a bad point never blocks the queue.
 */
export function validatePoint(p: { [K in keyof TrailPoint]?: unknown }, now: number): PointProblem[] {
  const out: PointProblem[] = [];
  if (typeof p.client_point_id !== 'string' || !UUID_V4.test(p.client_point_id)) out.push('client_point_id');
  const kind = typeof p.kind === 'string' && (POINT_KINDS as readonly string[]).includes(p.kind) ? (p.kind as PointKind) : null;
  if (!kind) out.push('kind');
  const at = typeof p.recorded_at === 'string' && RECORDED_AT.test(p.recorded_at) ? Date.parse(p.recorded_at) : NaN;
  if (!Number.isFinite(at)) out.push('recorded_at');
  else if (at > now + MAX_FUTURE_MS) out.push('future');
  else if (at < now - MAX_AGE_MS) out.push('too_old');
  const hasLat = p.lat !== undefined && p.lat !== null;
  const hasLon = p.lon !== undefined && p.lon !== null;
  if (hasLat && (!isNum(p.lat) || p.lat < -90 || p.lat > 90)) out.push('lat');
  if (hasLon && (!isNum(p.lon) || p.lon < -180 || p.lon > 180)) out.push('lon');
  if (kind === 'fix' && (!hasLat || !hasLon)) out.push('fix_without_location');
  // event points stay location-free: a fix that came at once is its own `fix` point
  if (kind && kind !== 'fix' && (hasLat || hasLon || p.accuracy_m !== undefined || p.mocked !== undefined)) out.push('location_on_event');
  if (p.accuracy_m !== undefined && (!isNum(p.accuracy_m) || p.accuracy_m < 0)) out.push('accuracy_m');
  if (p.mocked !== undefined && typeof p.mocked !== 'boolean') out.push('mocked');
  if (p.battery_pct !== undefined && (!isNum(p.battery_pct) || !Number.isInteger(p.battery_pct) || p.battery_pct < 0 || p.battery_pct > 100)) out.push('battery_pct');
  // the server drops a reason on any other kind and an unknown reason (the point itself is stored)
  if (p.end_reason !== undefined && (kind !== 'duty_end' || !(END_REASONS as readonly unknown[]).includes(p.end_reason))) out.push('end_reason');
  return out;
}

/** Request body for `POST /functions/v1/location-trail`; at most 500 points, oldest first. */
export function trailRequestBody(deviceId: string, secret: string, queue: readonly TrailPoint[]): { device_id: string; secret: string; points: TrailPoint[] } {
  const points = [...queue].sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at)).slice(0, MAX_POINTS_PER_REQUEST);
  return { device_id: deviceId, secret, points };
}

/** What the phone does with the server's answer (the native sender follows the same rules). */
export type SendOutcome =
  | { kind: 'accepted'; remove: string[] }
  /** 401 / 403: stop the service, drop nothing, card off duty */
  | { kind: 'blocked'; reason: 'unauthorized' | 'forbidden' }
  /** anything else (network, 5xx, 429, bad answer): keep everything, retry at the next tick / network back */
  | { kind: 'retry' };

export function sendOutcome(status: number | null, body: unknown, sent: readonly string[]): SendOutcome {
  if (status === 401) return { kind: 'blocked', reason: 'unauthorized' };
  if (status === 403) return { kind: 'blocked', reason: 'forbidden' };
  if (status === null || status < 200 || status >= 300) return { kind: 'retry' };
  const accepted = (body as { accepted?: unknown } | null)?.accepted;
  if (!Array.isArray(accepted)) return { kind: 'retry' };
  // only ids we sent are removed (an answer about other points is ignored)
  const mine = new Set(sent);
  return { kind: 'accepted', remove: accepted.filter((id): id is string => typeof id === 'string' && mine.has(id)) };
}
