// The SOS dispatcher (D90, docs/26-sos.md "Server"): woken by the database (private.wake_sos_dispatch(): after a
// new SOS, after an acknowledgement, and every minute by pg_cron while an SOS is open or a stop is pending), it
// loads the plan (sos_dispatch_plan(): open SOS -> ring, acknowledgements not yet dispatched -> stop, active alert
// phones of active staff), sends one FCM data message per SOS and phone, finishes the phones FCM no longer knows
// (UNREGISTERED / 404) and records the run (sos_dispatch_done()).
// Logs one line `{"event":"sos_dispatch", ...counts}`: never tokens, secrets or names.
// No npm imports: runs in Deno and in Node's type stripping (tests: services/intake/test/sos-dispatch.test.ts).
import type { RpcResult } from './common.ts';
import {
  type AccessTokenSource, buildFcmMessage, type FcmOutcome, type FetchLike, type SosMessageAlert, sendFcmMessage, type ServiceAccount,
} from './fcm.ts';

export const DISPATCH_SECRET_HEADER = 'x-sos-dispatch-secret';
/** Minimum length of SOS_DISPATCH_SECRET; a shorter one refuses every call. */
export const MIN_SECRET_LENGTH = 32;
/** Messages in flight at once. */
export const SEND_CONCURRENCY = 8;

export interface DispatchAlert extends SosMessageAlert {
  acknowledged_at: string | null;
}
export interface DispatchDevice {
  device_id: string;
  fcm_token: string;
}
export interface DispatchPlan {
  alerts: DispatchAlert[];
  devices: DispatchDevice[];
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The plan from sos_dispatch_plan(); malformed entries are dropped. */
export function parsePlan(data: unknown): DispatchPlan {
  const d = (Array.isArray(data) ? data[0] : data) as { alerts?: unknown; devices?: unknown } | null | undefined;
  const alerts: DispatchAlert[] = [];
  const devices: DispatchDevice[] = [];
  for (const a of Array.isArray(d?.alerts) ? d.alerts : []) {
    const r = a as Record<string, unknown>;
    if (!r || typeof r.sos_id !== 'string' || (r.kind !== 'ring' && r.kind !== 'stop')) continue;
    alerts.push({
      sos_id: r.sos_id, kind: r.kind, fe_name: strOrNull(r.fe_name), raised_at: strOrNull(r.raised_at),
      acknowledged_at: strOrNull(r.acknowledged_at), lat: num(r.lat), lon: num(r.lon), accuracy_m: num(r.accuracy_m),
    });
  }
  const seen = new Set<string>();
  for (const x of Array.isArray(d?.devices) ? d.devices : []) {
    const r = x as Record<string, unknown>;
    if (!r || typeof r.device_id !== 'string' || typeof r.fcm_token !== 'string' || !r.fcm_token || seen.has(r.fcm_token)) continue;
    seen.add(r.fcm_token);
    devices.push({ device_id: r.device_id, fcm_token: r.fcm_token });
  }
  return { alerts, devices };
}

export interface PlannedMessage {
  alert: DispatchAlert;
  device: DispatchDevice;
}

/** Every SOS to every phone: ring for an open SOS, stop for an acknowledged one. */
export function planMessages(plan: DispatchPlan): PlannedMessage[] {
  const out: PlannedMessage[] = [];
  for (const alert of plan.alerts) for (const device of plan.devices) out.push({ alert, device });
  return out;
}

export interface SendResult extends PlannedMessage {
  outcome: FcmOutcome;
}

/**
 * What to record: ring ids (always; bookkeeping, the next minute rings again), stop ids (unless every message of
 * that stop failed: then the stop stays pending and the next run retries it; a stop with no phone is done),
 * phones to finish (any UNREGISTERED answer).
 */
export function summarise(plan: DispatchPlan, results: SendResult[]): {
  ringIds: string[];
  stopIds: string[];
  unregisteredDeviceIds: string[];
} {
  const ringIds = plan.alerts.filter((a) => a.kind === 'ring').map((a) => a.sos_id);
  const stopIds = plan.alerts
    .filter((a) => a.kind === 'stop')
    .filter((a) => {
      const mine = results.filter((r) => r.alert.sos_id === a.sos_id);
      return mine.length === 0 || mine.some((r) => r.outcome === 'sent' || r.outcome === 'unregistered');
    })
    .map((a) => a.sos_id);
  const unregisteredDeviceIds = [...new Set(results.filter((r) => r.outcome === 'unregistered').map((r) => r.device.device_id))];
  return { ringIds, stopIds, unregisteredDeviceIds };
}

/** Run tasks with at most `limit` in flight; results in input order. */
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Constant-time comparison of the secret header (SHA-256 of both, then a full XOR scan). */
export async function checkDispatchSecret(given: string | null | undefined, expected: string | undefined): Promise<boolean> {
  if (!expected || expected.length < MIN_SECRET_LENGTH || given === null || given === undefined) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export interface DispatchDeps {
  /** Service-role rpc. */
  rpc(fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  fetch: FetchLike;
  /** Parsed FCM_SERVICE_ACCOUNT_JSON; null = not configured. */
  account: ServiceAccount | null;
  /** Cached OAuth access tokens for `account` (kept across requests by the caller). */
  tokens: AccessTokenSource | null;
  /** One structured log line (counts only). */
  log(entry: Record<string, unknown>): void;
}

export interface DispatchSummary {
  status: 'fcm_not_configured' | 'idle' | 'sent' | 'plan_failed' | 'oauth_failed' | 'record_failed';
  ring: number;
  stop: number;
  devices: number;
  sent: number;
  failed: number;
  unregistered: number;
}

export async function runDispatch(deps: DispatchDeps): Promise<DispatchSummary> {
  const s: DispatchSummary = { status: 'idle', ring: 0, stop: 0, devices: 0, sent: 0, failed: 0, unregistered: 0 };
  const done = (status: DispatchSummary['status'], extra: Record<string, unknown> = {}) => {
    s.status = status;
    deps.log({ event: 'sos_dispatch', ...s, ...extra });
    return s;
  };
  if (!deps.account || !deps.tokens) return done('fcm_not_configured');

  const p = await deps.rpc('sos_dispatch_plan', {});
  if (p.error) return done('plan_failed', { code: p.error.code ?? 'unknown' });
  const plan = parsePlan(p.data);
  s.ring = plan.alerts.filter((a) => a.kind === 'ring').length;
  s.stop = plan.alerts.length - s.ring;
  s.devices = plan.devices.length;
  if (plan.alerts.length === 0) return done('idle');

  const messages = planMessages(plan);
  let results: SendResult[] = [];
  if (messages.length > 0) {
    let token: string;
    try {
      token = await deps.tokens.get();
    } catch (e) {
      const status = (e as { status?: unknown }).status;
      return done('oauth_failed', { http_status: typeof status === 'number' ? status : null });
    }
    const account = deps.account;
    let authRefused = false;
    results = await mapLimited(messages, SEND_CONCURRENCY, async (m) => {
      const outcome = await sendFcmMessage(deps.fetch, account.project_id, token, buildFcmMessage(m.device.fcm_token, m.alert));
      if (outcome === 'auth') authRefused = true;
      return { ...m, outcome };
    });
    if (authRefused) deps.tokens.invalidate();
  }
  s.sent = results.filter((r) => r.outcome === 'sent').length;
  s.failed = results.filter((r) => r.outcome === 'failed' || r.outcome === 'auth').length;
  const rec = summarise(plan, results);
  s.unregistered = rec.unregisteredDeviceIds.length;

  const d = await deps.rpc('sos_dispatch_done', {
    p_ring_ids: rec.ringIds, p_stop_ids: rec.stopIds, p_unregistered_device_ids: rec.unregisteredDeviceIds,
  });
  if (d.error) return done('record_failed', { code: d.error.code ?? 'unknown' });
  return done('sent');
}

/** Before any work: the caller must send the shared secret. */
export async function authorizeDispatch(
  method: string,
  headerValue: string | null,
  expected: string | undefined,
): Promise<{ ok: true } | { ok: false; status: number; body: Record<string, unknown> }> {
  if (method !== 'POST') return { ok: false, status: 405, body: { ok: false, error: { code: 'method_not_allowed', message: 'Use POST.' } } };
  if (!expected || expected.length < MIN_SECRET_LENGTH) {
    return { ok: false, status: 503, body: { ok: false, error: { code: 'not_configured', message: 'SOS_DISPATCH_SECRET is not set.' } } };
  }
  if (!(await checkDispatchSecret(headerValue, expected))) {
    return { ok: false, status: 401, body: { ok: false, error: { code: 'unauthorized', message: 'Wrong or missing secret.' } } };
  }
  return { ok: true };
}
