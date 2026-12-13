// D90 calls to the `sos` edge function (contract: supabase/functions/sos/README.md, handler
// supabase/functions/_shared/sos/handler.ts). The JS off-duty path posts with the signed-in user's JWT; the native
// duty path (SosSender.kt) posts the same bodies with the D89 device credential and reads the answers by the same rules.
// Pure except `postSos` (fetch injected).
import type { SosLocation, SosServerStatus, SosSource } from './types';

/** The server takes at most 20 locations per request. */
export const MAX_LOCATIONS_PER_REQUEST = 20;
/** Internet retry while the server has not confirmed (decision 9; also on the network callback). */
export const RETRY_MS = 15_000;

export interface RaiseInput {
  clientSosId: string;
  /** device time with offset */
  raisedAt: string;
  batteryPct: number | null;
  source: SosSource;
  locations: readonly SosLocation[];
}

/** POST body `action: raise` (JWT path: no device_id / secret). Locations newest first, at most 20. */
export function raiseBody(r: RaiseInput, device?: { device_id: string; secret: string }): Record<string, unknown> {
  return {
    action: 'raise',
    ...(device ? { device_id: device.device_id, secret: device.secret } : {}),
    client_sos_id: r.clientSosId,
    raised_at: r.raisedAt,
    ...(r.batteryPct !== null ? { battery_pct: r.batteryPct } : {}),
    source: r.source,
    locations: newestFirst(r.locations).slice(0, MAX_LOCATIONS_PER_REQUEST),
  };
}

/** POST body `action: update`: new fixes, or `locations: []` as the status poll. */
export function updateBody(sosId: string, locations: readonly SosLocation[], device?: { device_id: string; secret: string }): Record<string, unknown> {
  return {
    action: 'update',
    ...(device ? { device_id: device.device_id, secret: device.secret } : {}),
    sos_id: sosId,
    locations: newestFirst(locations).slice(0, MAX_LOCATIONS_PER_REQUEST),
  };
}

export function newestFirst(locations: readonly SosLocation[]): SosLocation[] {
  return [...locations].sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at));
}

export type SosAnswer =
  | { kind: 'ok'; status: SosServerStatus }
  /** network error, 5xx, 429, an answer without an SOS id: try again (after `retryMs`) */
  | { kind: 'retry'; retryMs: number }
  /** JWT path 401 `unauthorized`: refresh the session, then retry */
  | { kind: 'reauth' }
  /** device path 401 `device_unknown`, or 403 `not_allowed`: the internet path cannot work (the SMS path still can) */
  | { kind: 'blocked'; reason: 'unauthorized' | 'forbidden' }
  /** 404 `sos_unknown` on an update: raise again (same client_sos_id, idempotent) */
  | { kind: 'unknown_sos' }
  /** 400 / 413: drop the locations of that request, then retry (a bad point must never block the SOS) */
  | { kind: 'bad_request' };

const errorCode = (body: unknown): string | null => {
  const e = (body as { error?: { code?: unknown } } | null)?.error;
  return e && typeof e.code === 'string' ? e.code : null;
};

/** What the phone does with an answer (README "Answers" table). `retryAfterSec` from the Retry-After header. */
export function parseSosAnswer(status: number | null, body: unknown, retryAfterSec?: number | null): SosAnswer {
  if (status === null) return { kind: 'retry', retryMs: RETRY_MS };
  if (status >= 200 && status < 300) {
    const b = body as Record<string, unknown> | null;
    if (!b || typeof b !== 'object' || typeof b.sos_id !== 'string') return { kind: 'retry', retryMs: RETRY_MS };
    const s = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null);
    return {
      kind: 'ok',
      status: {
        sos_id: b.sos_id,
        acknowledged: b.acknowledged === true,
        acknowledged_at: s(b.acknowledged_at),
        acknowledged_by_name: s(b.acknowledged_by_name),
        ack_note: s(b.ack_note),
        stored: typeof b.stored === 'number' ? b.stored : 0,
        rejected: typeof b.rejected === 'number' ? b.rejected : 0,
      },
    };
  }
  const code = errorCode(body);
  if (status === 401) return code === 'unauthorized' ? { kind: 'reauth' } : { kind: 'blocked', reason: 'unauthorized' };
  if (status === 403) return { kind: 'blocked', reason: 'forbidden' };
  if (status === 404) return { kind: 'unknown_sos' };
  if (status === 400 || status === 413) return { kind: 'bad_request' };
  if (status === 429 && typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    // never wait longer than a minute in an emergency: the in-memory limit is per minute
    return { kind: 'retry', retryMs: Math.min(60_000, Math.max(RETRY_MS, retryAfterSec * 1000)) };
  }
  return { kind: 'retry', retryMs: RETRY_MS };
}

export interface PostConfig {
  /** EXPO_PUBLIC_SUPABASE_URL */
  url: string;
  /** EXPO_PUBLIC_SUPABASE_ANON_KEY (apikey header, like every function call) */
  anonKey: string;
  /** the field user's access token (JWT path) */
  accessToken?: string | null;
  fetch: typeof fetch;
  /** give up after this long (the SMS decision must not wait for a hanging request) */
  timeoutMs?: number;
}

/** POST /functions/v1/sos. Never throws: a network error / timeout is `retry`. */
export async function postSos(cfg: PostConfig, body: Record<string, unknown>): Promise<SosAnswer> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs ?? 15_000);
  try {
    const res = await cfg.fetch(`${cfg.url.replace(/\/+$/, '')}/functions/v1/sos`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: cfg.anonKey,
        ...(cfg.accessToken ? { Authorization: `Bearer ${cfg.accessToken}` } : {}),
      },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    let json: unknown = null;
    try { json = await res.json(); } catch { json = null; }
    const ra = Number(res.headers.get('Retry-After'));
    return parseSosAnswer(res.status, json, Number.isFinite(ra) ? ra : null);
  } catch {
    return { kind: 'retry', retryMs: RETRY_MS };
  } finally {
    clearTimeout(timer);
  }
}
