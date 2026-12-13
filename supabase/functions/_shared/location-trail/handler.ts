// Request flow of the `location-trail` function (D89, docs/25-fe-location-trail.md) against an injected gateway, so
// the whole flow is tested from Node with fakes (services/intake/test/location-trail.test.ts). The Deno entry point
// (../../location-trail/index.ts) wires `rpc` to a service-role supabase-js client.
//
// The phone's duty service posts its queued points with the per-device credential registered at sign-in (same
// secret as the remote-sign-out drain, D43): no user JWT. Every decision is made in SQL:
//   location_device_check(device_id, secret)  secret hash, failed-secret lock and DB rate limit (drain_check), device
//                                              not finished, profile an active field operator;
//   record_location_points(profile, device, points)  per-point validation, idempotent on client_point_id.
// This layer caps the body (256 KB) and the batch (500 points), limits each device to 30 requests a minute in
// memory, and maps results to HTTP. The device secret is never logged.
// No npm imports: runs in Deno and in Node's type stripping.
import { createRateLimit, type RateLimit } from '../evidence-view/logic.ts';

export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_POINTS = 500;
/** Requests per device per minute (best effort, per isolate). */
export const DEVICE_CALLS_PER_MINUTE = 30;

export type ErrorCode =
  | 'method_not_allowed'
  | 'payload_too_large'
  | 'invalid_body'
  | 'invalid_input'
  | 'device_unknown'
  | 'not_allowed'
  | 'device_locked'
  | 'rate_limited'
  | 'internal';

export interface DbErrorLike {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
}

export interface Gateway {
  /** Service-role rpc. */
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: DbErrorLike | null }>;
  /** Error log without secrets (codes / ids only). */
  logError(msg: string): void;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
  /** Seconds; set on 429 (Retry-After header). */
  retryAfter?: number;
}

export interface LocationTrailRequest {
  device_id: string;
  secret: string;
  /** Passed to the RPC as is; each point is validated there. */
  points: unknown[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;

const fail = (status: number, code: ErrorCode, message: string, extra: Partial<Reply> = {}): Reply => ({
  status, body: { ok: false, error: { code, message } }, ...extra,
});

/** A per-device limiter: 30 requests in any one-minute window. */
export function createDeviceLimit(): RateLimit {
  return createRateLimit({ calls: DEVICE_CALLS_PER_MINUTE, ids: DEVICE_CALLS_PER_MINUTE });
}

export function parseRequest(body: unknown): { ok: true; value: LocationTrailRequest } | { ok: false; reply: Reply } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, reply: fail(400, 'invalid_body', 'Send a JSON object.') };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.device_id !== 'string' || !UUID.test(b.device_id)) {
    return { ok: false, reply: fail(400, 'invalid_input', 'device_id must be a UUID.') };
  }
  if (typeof b.secret !== 'string' || !HEX64.test(b.secret)) {
    return { ok: false, reply: fail(400, 'invalid_input', 'secret must be 64 lower-case hex characters.') };
  }
  if (!Array.isArray(b.points)) return { ok: false, reply: fail(400, 'invalid_input', 'points must be an array.') };
  if (b.points.length > MAX_POINTS) {
    return { ok: false, reply: fail(400, 'invalid_input', `Send at most ${MAX_POINTS} points per request.`) };
  }
  return { ok: true, value: { device_id: b.device_id.toLowerCase(), secret: b.secret, points: b.points } };
}

function retrySeconds(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.ceil(n), 86_400) : fallback;
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

export async function handleLocationTrail(
  method: string,
  bodyText: string,
  gw: Gateway,
  limit: RateLimit,
  now: () => Date = () => new Date(),
): Promise<Reply> {
  if (method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.');
  // cheap check first (a UTF-16 length is never above the UTF-8 byte length)
  if (bodyText.length > MAX_BODY_BYTES || byteLength(bodyText) > MAX_BODY_BYTES) {
    return fail(413, 'payload_too_large', `The request is larger than ${MAX_BODY_BYTES / 1024} KB. Send fewer points.`);
  }
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return fail(400, 'invalid_body', 'Send a JSON object.');
  }
  const parsed = parseRequest(body);
  if (!parsed.ok) return parsed.reply;
  const req = parsed.value;

  const wait = limit.take(req.device_id, 1, now().getTime());
  if (wait !== null) return fail(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfter: wait });

  const chk = await gw.rpc('location_device_check', { p_device_id: req.device_id, p_secret: req.secret });
  if (chk.error) {
    gw.logError(`location_device_check failed: ${chk.error.code ?? 'unknown'} device ${req.device_id}`);
    return fail(500, 'internal', 'Something went wrong. Try again later.');
  }
  const row = (Array.isArray(chk.data) ? chk.data[0] : chk.data) as
    | { result?: string; profile_id?: string | null; retry_after_seconds?: number | null }
    | undefined;
  switch (row?.result) {
    case 'ok':
      break;
    case 'device_unknown':
      return fail(401, 'device_unknown', 'This phone is not recognised. Sign in again.');
    case 'not_allowed':
      return fail(403, 'not_allowed', 'This account can no longer send locations.');
    case 'device_locked':
      return fail(429, 'device_locked', 'Too many failed attempts. Try again later.', {
        retryAfter: retrySeconds(row.retry_after_seconds, 3600),
      });
    case 'rate_limited':
      return fail(429, 'rate_limited', 'Too many requests. Try again later.', {
        retryAfter: retrySeconds(row.retry_after_seconds, 60),
      });
    default:
      gw.logError(`location_device_check: unexpected answer for device ${req.device_id}`);
      return fail(500, 'internal', 'Something went wrong. Try again later.');
  }
  if (typeof row.profile_id !== 'string' || !UUID.test(row.profile_id)) {
    gw.logError(`location_device_check: ok without a profile for device ${req.device_id}`);
    return fail(500, 'internal', 'Something went wrong. Try again later.');
  }

  if (req.points.length === 0) return { status: 200, body: { ok: true, accepted: [], rejected: 0 } };

  const rec = await gw.rpc('record_location_points', {
    p_profile_id: row.profile_id, p_device_id: req.device_id, p_points: req.points,
  });
  if (rec.error) {
    // 42501: the device or user lost the right between the two calls (remote sign-out, deactivation)
    if (rec.error.code === '42501') return fail(403, 'not_allowed', 'This account can no longer send locations.');
    if (rec.error.code === '22023') return fail(400, 'invalid_input', rec.error.message ?? 'Invalid points.');
    gw.logError(`record_location_points failed: ${rec.error.code ?? 'unknown'} device ${req.device_id}`);
    return fail(500, 'internal', 'Something went wrong. Try again later.');
  }
  const out = (rec.data ?? {}) as { accepted?: unknown; rejected?: unknown };
  const accepted = Array.isArray(out.accepted) ? out.accepted.filter((x): x is string => typeof x === 'string') : [];
  const rejected = typeof out.rejected === 'number' ? out.rejected : 0;
  return { status: 200, body: { ok: true, accepted, rejected } };
}
