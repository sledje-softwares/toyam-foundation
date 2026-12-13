// Request flow of the `alert-device` function (D90, docs/26-sos.md): the office phone's Toyam Alert app (also its
// native AlarmService with JS dead) asks which SOS are open / acknowledged, or sends a new FCM token. Credential: the
// {device_id, secret} that register_alert_device() answered once at sign-in (only its SHA-256 is stored). Every
// decision is made in SQL (alert_device_state / alert_device_token: secret hash, failed-secret lock, DB rate limit,
// device not finished, owner an active staff user). This layer caps the body (16 KB), limits each device to 30
// requests a minute in memory and maps results to HTTP. The secret and the token are never logged.
// No npm imports: runs in Deno and in Node's type stripping (tests: services/intake/test/sos-alert-device.test.ts).
import { createRateLimit, type RateLimit } from '../evidence-view/logic.ts';
import { fail, HEX64, internal, parseJsonObject, type Reply, retrySeconds, type RpcResult, tooLarge, UUID } from './common.ts';

export type { Reply } from './common.ts';

export const ALERT_MAX_BODY_BYTES = 16 * 1024;
export const ALERT_CALLS_PER_MINUTE = 30;

export interface AlertDeviceGateway {
  /** Service-role rpc. */
  rpc(fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  logError(msg: string): void;
}

export function createAlertDeviceLimit(): RateLimit {
  return createRateLimit({ calls: ALERT_CALLS_PER_MINUTE, ids: ALERT_CALLS_PER_MINUTE });
}

export type AlertDeviceRequest =
  | { action: 'state'; device_id: string; secret: string }
  | { action: 'token'; device_id: string; secret: string; fcm_token: string };

/** Same rule as private.valid_fcm_token(): 16-4096 characters, no whitespace or control characters. */
export function validFcmToken(t: unknown): t is string {
  // deno-lint-ignore no-control-regex
  return typeof t === 'string' && t.length >= 16 && t.length <= 4096 && !/[\s\u0000-\u001f\u007f]/.test(t);
}

export function parseAlertDeviceRequest(b: Record<string, unknown>): { ok: true; value: AlertDeviceRequest } | { ok: false; reply: Reply } {
  const bad = (m: string) => ({ ok: false as const, reply: fail(400, 'invalid_input', m) });
  if (b.action !== 'state' && b.action !== 'token') return bad('action must be "state" or "token".');
  if (typeof b.device_id !== 'string' || !UUID.test(b.device_id)) return bad('device_id must be a UUID.');
  if (typeof b.secret !== 'string' || !HEX64.test(b.secret)) return bad('secret must be 64 lower-case hex characters.');
  const device_id = b.device_id.toLowerCase();
  if (b.action === 'state') return { ok: true, value: { action: 'state', device_id, secret: b.secret } };
  if (!validFcmToken(b.fcm_token)) return bad('fcm_token must be 16-4096 characters without spaces.');
  return { ok: true, value: { action: 'token', device_id, secret: b.secret, fcm_token: b.fcm_token } };
}

function credentialFailure(row: { result?: unknown; retry_after_seconds?: unknown }): Reply | null {
  switch (row.result) {
    case 'ok':
      return null;
    case 'device_unknown':
      return fail(401, 'device_unknown', 'This phone is not registered. Sign in again.');
    case 'not_allowed':
      return fail(403, 'not_allowed', 'This account can no longer receive SOS alerts.');
    case 'device_locked':
      return fail(429, 'device_locked', 'Too many failed attempts. Try again later.', { retryAfter: retrySeconds(row.retry_after_seconds, 3600) });
    case 'rate_limited':
      return fail(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfter: retrySeconds(row.retry_after_seconds, 60) });
    default:
      return internal();
  }
}

export async function handleAlertDevice(
  method: string,
  bodyText: string,
  gw: AlertDeviceGateway,
  limit: RateLimit,
  now: () => Date = () => new Date(),
): Promise<Reply> {
  if (method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.');
  if (tooLarge(bodyText, ALERT_MAX_BODY_BYTES)) return fail(413, 'payload_too_large', 'The request is too large.');
  const b = parseJsonObject(bodyText);
  if (!b) return fail(400, 'invalid_body', 'Send a JSON object.');
  const parsed = parseAlertDeviceRequest(b);
  if (!parsed.ok) return parsed.reply;
  const req = parsed.value;

  const wait = limit.take(req.device_id, 1, now().getTime());
  if (wait !== null) return fail(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfter: wait });

  const res = req.action === 'state'
    ? await gw.rpc('alert_device_state', { p_device_id: req.device_id, p_secret: req.secret })
    : await gw.rpc('alert_device_token', { p_device_id: req.device_id, p_secret: req.secret, p_fcm_token: req.fcm_token });
  if (res.error) {
    if (res.error.code === '22023') return fail(400, 'invalid_input', 'fcm_token must be 16-4096 characters without spaces.');
    gw.logError(`alert_device_${req.action} failed: ${res.error.code ?? 'unknown'} device ${req.device_id}`);
    return internal();
  }
  const row = (res.data ?? {}) as { result?: unknown; retry_after_seconds?: unknown; sos?: unknown };
  const failure = credentialFailure(row);
  if (failure) {
    if (failure.status === 500) gw.logError(`alert_device_${req.action}: unexpected answer for device ${req.device_id}`);
    return failure;
  }
  if (req.action === 'token') return { status: 200, body: { ok: true } };
  return { status: 200, body: { ok: true, sos: Array.isArray(row.sos) ? row.sos : [] } };
}
