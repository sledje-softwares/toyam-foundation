// Request flow of the `sos-sms` function (D90 decision 9, docs/26-sos.md): an SMS provider forwards the SMS the
// field app sent when the internet path failed. Checks the URL key (?key=, constant time against
// SOS_SMS_WEBHOOK_KEY), maps the request with the provider adapter, parses the body, and calls the service-role RPC
// raise_sos_by_sms (sender lookup, idempotency, rate limit and joining rules are all in SQL).
// After a valid key it always answers 200 (so the provider does not retry forever), except 500 when the database
// fails (a retry is then wanted and harmless: idempotent on the provider message id). Logs mask the sender's number
// (all but the last 4 digits) and never the key. No npm imports: Deno and Node type stripping
// (tests: services/intake/test/sos-sms.test.ts).
import type { RpcResult } from './common.ts';
import type { SmsAdapter } from './sms-adapters.ts';
import { maskPhone, parseSosSms } from './sms.ts';

export const SMS_MAX_BODY_BYTES = 16 * 1024;
/** Minimum length of SOS_SMS_WEBHOOK_KEY; a shorter one refuses every call. */
export const MIN_WEBHOOK_KEY_LENGTH = 24;

export interface SosSmsGateway {
  /** Service-role rpc. */
  rpc(fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  /** One structured log line. */
  log(entry: Record<string, unknown>): void;
}

export interface SosSmsRequest {
  method: string;
  url: string;
  contentType: string;
  bodyText: string;
  /** The declared Content-Length is over the cap: the body was not read. */
  declaredTooLarge?: boolean;
}

export interface SosSmsReply {
  status: number;
  body: Record<string, unknown>;
}

/** Constant-time comparison (SHA-256 of both, then a full XOR scan). */
export async function keyMatches(given: string | null, expected: string | undefined): Promise<boolean> {
  if (!expected || expected.length < MIN_WEBHOOK_KEY_LENGTH || given === null) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(given)), crypto.subtle.digest('SHA-256', enc.encode(expected))]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function keyParam(url: string): string | null {
  try {
    return new URL(url).searchParams.get('key');
  } catch {
    return null;
  }
}

export async function handleSosSms(
  req: SosSmsRequest,
  env: { key: string | undefined; adapter: SmsAdapter | null },
  gw: SosSmsGateway,
  now: () => Date = () => new Date(),
): Promise<SosSmsReply> {
  if (req.method !== 'POST') return { status: 405, body: { ok: false, error: { code: 'method_not_allowed', message: 'Use POST.' } } };
  if (!env.key || env.key.length < MIN_WEBHOOK_KEY_LENGTH || !env.adapter) {
    gw.log({ event: 'sos_sms', outcome: 'not_configured' });
    return { status: 503, body: { ok: false, error: { code: 'not_configured', message: 'The SMS webhook is not configured.' } } };
  }
  if (!(await keyMatches(keyParam(req.url), env.key))) {
    return { status: 401, body: { ok: false, error: { code: 'unauthorized', message: 'Wrong or missing key.' } } };
  }
  const provider = env.adapter.name;
  const ignored = (why: string): SosSmsReply => {
    gw.log({ event: 'sos_sms', outcome: 'invalid', reason: why, provider });
    return { status: 200, body: { ok: true, outcome: 'invalid' } };
  };
  if (req.declaredTooLarge || req.bodyText.length > SMS_MAX_BODY_BYTES || new TextEncoder().encode(req.bodyText).length > SMS_MAX_BODY_BYTES) {
    return ignored('too_large');
  }
  const t = now();
  const sms = await env.adapter.parse({ contentType: req.contentType, bodyText: req.bodyText }, t);
  if (!sms) return ignored('no_sms');

  const receivedAt = sms.received_at ? new Date(sms.received_at) : t;
  const p = parseSosSms(sms.text, receivedAt);
  const res = await gw.rpc('raise_sos_by_sms', {
    p_provider: provider,
    p_provider_message_id: sms.provider_message_id,
    p_from: sms.from,
    p_body: sms.text,
    p_received_at: sms.received_at,
    p_is_sos: p.isSos,
    p_short_id: p.shortId,
    p_location: p.location,
    p_battery: p.battery_pct,
  });
  if (res.error) {
    gw.log({ event: 'sos_sms', outcome: 'db_error', code: res.error.code ?? 'unknown', from: maskPhone(sms.from), provider });
    return { status: 500, body: { ok: false, error: { code: 'internal', message: 'Try again later.' } } };
  }
  const d = (res.data ?? {}) as { outcome?: unknown; sos_id?: unknown; duplicate?: unknown; acknowledged?: unknown };
  const outcome = typeof d.outcome === 'string' ? d.outcome : 'unknown';
  gw.log({
    event: outcome === 'unknown_sender' || outcome === 'ambiguous_sender' ? 'sos_sms_unknown_sender' : 'sos_sms',
    outcome,
    duplicate: d.duplicate === true,
    from: maskPhone(sms.from),
    provider,
    has_location: p.location !== null,
  });
  return {
    status: 200,
    body: {
      ok: true,
      outcome,
      duplicate: d.duplicate === true,
      sos_id: typeof d.sos_id === 'string' ? d.sos_id : null,
      acknowledged: d.acknowledged === true,
    },
  };
}
