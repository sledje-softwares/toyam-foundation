// Request flow of the `alert-device` function (D90, docs/26-sos.md): the office phone's Toyam Alert app (also its
// native AlarmService with JS dead) asks which SOS are open / acknowledged, sends a new FCM token, or forwards an SOS
// SMS it received (action sms, decision 11: same parser as sos-sms, provider 'alert_app', a message id made from the
// sender, text and minute so two phones forwarding the same SMS dedupe to one record and one SOS). Credential: the
// {device_id, secret} that register_alert_device() answered once at sign-in (only its SHA-256 is stored). Every
// decision is made in SQL (alert_device_state / alert_device_token / alert_device_sms: secret hash, failed-secret lock, DB rate limit,
// device not finished, owner an active staff user). This layer caps the body (16 KB), limits each device to 30
// requests a minute in memory and maps results to HTTP. The secret, the token and the SMS sender / text are never
// logged.
// No npm imports: runs in Deno and in Node's type stripping (tests: services/intake/test/sos-alert-device.test.ts).
import { createRateLimit, type RateLimit } from '../evidence-view/logic.ts';
import { fail, HEX64, internal, ISO_WITH_OFFSET, parseJsonObject, type Reply, retrySeconds, type RpcResult, tooLarge, UUID } from './common.ts';
import { normaliseIndianPhone, parseSosSms } from './sms.ts';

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

/** Longest SMS text accepted from a phone (a multi-part SMS joined); the database keeps the first 1000 characters. */
export const ALERT_SMS_MAX_BODY = 1600;
/** Longest sender accepted (the database keeps 64). */
export const ALERT_SMS_MAX_FROM = 64;

export type AlertDeviceRequest =
  | { action: 'state'; device_id: string; secret: string }
  | { action: 'token'; device_id: string; secret: string; fcm_token: string }
  | {
    action: 'sms';
    device_id: string;
    secret: string;
    from: string;
    body: string;
    /** The time the phone received the SMS; null when the phone sent none or an unusable one (the server time is used). */
    received_at: Date | null;
  };

/** Same rule as private.valid_fcm_token(): 16-4096 characters, no whitespace or control characters. */
export function validFcmToken(t: unknown): t is string {
  // deno-lint-ignore no-control-regex
  return typeof t === 'string' && t.length >= 16 && t.length <= 4096 && !/[\s\u0000-\u001f\u007f]/.test(t);
}

export function parseAlertDeviceRequest(b: Record<string, unknown>): { ok: true; value: AlertDeviceRequest } | { ok: false; reply: Reply } {
  const bad = (m: string) => ({ ok: false as const, reply: fail(400, 'invalid_input', m) });
  if (b.action !== 'state' && b.action !== 'token' && b.action !== 'sms') return bad('action must be "state", "token" or "sms".');
  if (typeof b.device_id !== 'string' || !UUID.test(b.device_id)) return bad('device_id must be a UUID.');
  if (typeof b.secret !== 'string' || !HEX64.test(b.secret)) return bad('secret must be 64 lower-case hex characters.');
  const device_id = b.device_id.toLowerCase();
  if (b.action === 'state') return { ok: true, value: { action: 'state', device_id, secret: b.secret } };
  if (b.action === 'sms') {
    if (typeof b.from !== 'string' || b.from.trim() === '' || b.from.length > ALERT_SMS_MAX_FROM) return bad(`from must be the sender (1-${ALERT_SMS_MAX_FROM} characters).`);
    if (typeof b.body !== 'string' || b.body.trim() === '' || b.body.length > ALERT_SMS_MAX_BODY) return bad(`body must be the SMS text (1-${ALERT_SMS_MAX_BODY} characters).`);
    return { ok: true, value: { action: 'sms', device_id, secret: b.secret, from: b.from.trim(), body: b.body, received_at: parseReceivedAt(b.received_at) } };
  }
  if (!validFcmToken(b.fcm_token)) return bad('fcm_token must be 16-4096 characters without spaces.');
  return { ok: true, value: { action: 'token', device_id, secret: b.secret, fcm_token: b.fcm_token } };
}

/**
 * received_at as the phone sent it: ISO 8601 with an offset, or epoch milliseconds (Android SmsMessage
 * getTimestampMillis). Anything else, or a time after 2000-01-01 that is not usable, gives null (server time).
 */
export function parseReceivedAt(v: unknown): Date | null {
  let d: Date | null = null;
  if (typeof v === 'string' && ISO_WITH_OFFSET.test(v.trim())) d = new Date(v.trim());
  else if (typeof v === 'number' && Number.isFinite(v)) d = new Date(v);
  if (!d || Number.isNaN(d.getTime()) || d.getTime() < Date.UTC(2000, 0, 1) || d.getTime() > Date.UTC(2100, 0, 1)) return null;
  return d;
}

/** The minute of a time, ISO UTC (`2026-12-14T04:41:00.000Z`). */
export function minuteIso(d: Date): string {
  return new Date(Math.floor(d.getTime() / 60_000) * 60_000).toISOString();
}

async function sha256Hex(text: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Message id of an SMS forwarded by an alert phone: 'app:' + SHA-256 hex of
 * `${normalised from}|${body}|${received_at truncated to the minute, ISO UTC}`. normalised from = E.164 when the
 * sender is a phone number (same rule as private.phone_e164), else the sender trimmed.
 */
export async function forwardedSmsId(from: string, body: string, receivedAt: Date): Promise<string> {
  const sender = normaliseIndianPhone(from) ?? from.trim();
  return `app:${await sha256Hex(`${sender}|${body}|${minuteIso(receivedAt)}`)}`;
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

  let res: RpcResult;
  if (req.action === 'state') {
    res = await gw.rpc('alert_device_state', { p_device_id: req.device_id, p_secret: req.secret });
  } else if (req.action === 'token') {
    res = await gw.rpc('alert_device_token', { p_device_id: req.device_id, p_secret: req.secret, p_fcm_token: req.fcm_token });
  } else {
    const receivedAt = req.received_at ?? now();
    const p = parseSosSms(req.body, receivedAt);
    res = await gw.rpc('alert_device_sms', {
      p_device_id: req.device_id,
      p_secret: req.secret,
      p_provider_message_id: await forwardedSmsId(req.from, req.body, receivedAt),
      p_from: req.from,
      p_body: req.body,
      p_received_at: receivedAt.toISOString(),
      p_is_sos: p.isSos,
      p_short_id: p.shortId,
      p_location: p.location,
      p_battery: p.battery_pct,
    });
  }
  if (res.error) {
    if (res.error.code === '22023') {
      return fail(400, 'invalid_input', req.action === 'token' ? 'fcm_token must be 16-4096 characters without spaces.' : 'The SMS could not be read.');
    }
    gw.logError(`alert_device_${req.action} failed: ${res.error.code ?? 'unknown'} device ${req.device_id}`);
    return internal();
  }
  const row = (res.data ?? {}) as {
    result?: unknown; retry_after_seconds?: unknown; sos?: unknown; outcome?: unknown; duplicate?: unknown; sos_id?: unknown; acknowledged?: unknown;
  };
  const failure = credentialFailure(row);
  if (failure) {
    if (failure.status === 500) gw.logError(`alert_device_${req.action}: unexpected answer for device ${req.device_id}`);
    return failure;
  }
  if (req.action === 'token') return { status: 200, body: { ok: true } };
  if (req.action === 'sms') {
    return {
      status: 200,
      body: {
        ok: true,
        outcome: typeof row.outcome === 'string' ? row.outcome : 'unknown',
        duplicate: row.duplicate === true,
        sos_id: typeof row.sos_id === 'string' ? row.sos_id : null,
        acknowledged: row.acknowledged === true,
      },
    };
  }
  return { status: 200, body: { ok: true, sos: Array.isArray(row.sos) ? row.sos : [] } };
}
