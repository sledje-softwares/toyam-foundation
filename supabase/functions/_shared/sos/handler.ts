// Request flow of the `sos` function (D90, docs/26-sos.md "Server"): the FE's phone raises an SOS or adds locations
// to it. Tested from Node with fakes (services/intake/test/sos.test.ts); the Deno entry point (../../sos/index.ts)
// wires the gateway to supabase-js.
//
// Two ways in:
//   device credential  {device_id, secret} in the body, exactly as location-trail (D89): location_device_check()
//                      (secret hash, failed-secret lock, DB rate limit, device not finished, active field operator),
//                      then the service-role RPCs raise_sos_for_device / add_sos_locations_for_device.
//                      Used by the native duty service (on duty, also from the notification bar with JS dead).
//   user JWT           Authorization: Bearer <field user's access token> (off-duty in-app path): verified with
//                      auth.getUser, then raise_sos / add_sos_locations run AS that user (is_field() decides).
// This layer caps the body (64 KB) and the locations (20 per request), limits each device / user to 30 requests a
// minute in memory, and maps results to HTTP. Secrets and tokens are never logged.
// No npm imports: runs in Deno and in Node's type stripping.
import { createRateLimit, type RateLimit } from '../evidence-view/logic.ts';
import {
  fail, firstRow, internal, ISO_WITH_OFFSET, HEX64, parseJsonObject, type Reply, retrySeconds, type RpcResult, tooLarge, UUID,
} from './common.ts';

export type { Reply } from './common.ts';

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_LOCATIONS = 20;
/** Requests per device (or user) per minute (best effort, per isolate). */
export const CALLS_PER_MINUTE = 30;

export interface SosGateway {
  /** Service-role rpc. */
  rpc(fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  /** The user id of a valid access token, or null. */
  userId(jwt: string): Promise<string | null>;
  /** rpc with the user's own JWT (auth.uid(), RLS). */
  rpcAsUser(jwt: string, fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  /** Error log without secrets (codes / ids only). */
  logError(msg: string): void;
}

export type SosRequest =
  | {
      action: 'raise';
      client_sos_id: string;
      raised_at: string | null;
      battery_pct: number | null;
      source: 'notification' | 'app';
      locations: unknown[];
    }
  | { action: 'update'; sos_id: string; locations: unknown[] };

export type Credential = { kind: 'device'; device_id: string; secret: string } | { kind: 'none' };

export function createSosLimit(): RateLimit {
  return createRateLimit({ calls: CALLS_PER_MINUTE, ids: CALLS_PER_MINUTE });
}

type Parsed<T> = { ok: true; value: T } | { ok: false; reply: Reply };
const bad = (message: string): { ok: false; reply: Reply } => ({ ok: false, reply: fail(400, 'invalid_input', message) });

/** Body credential: both device_id and secret, or neither (then the JWT path). */
export function parseCredential(b: Record<string, unknown>): Parsed<Credential> {
  if (b.device_id === undefined && b.secret === undefined) return { ok: true, value: { kind: 'none' } };
  if (typeof b.device_id !== 'string' || !UUID.test(b.device_id)) return bad('device_id must be a UUID.');
  if (typeof b.secret !== 'string' || !HEX64.test(b.secret)) return bad('secret must be 64 lower-case hex characters.');
  return { ok: true, value: { kind: 'device', device_id: b.device_id.toLowerCase(), secret: b.secret } };
}

export function parseSosRequest(b: Record<string, unknown>): Parsed<SosRequest> {
  let locations: unknown[] = [];
  if (b.locations !== undefined && b.locations !== null) {
    if (!Array.isArray(b.locations)) return bad('locations must be an array.');
    if (b.locations.length > MAX_LOCATIONS) return bad(`Send at most ${MAX_LOCATIONS} locations per request.`);
    locations = b.locations;
  }
  if (b.action === 'raise') {
    if (typeof b.client_sos_id !== 'string' || !UUID.test(b.client_sos_id)) return bad('client_sos_id must be a UUID.');
    if (b.source !== 'notification' && b.source !== 'app') return bad('source must be "notification" or "app".');
    // never refuse an SOS for a bad clock or battery value: the server uses its own time / stores nothing
    const raisedAt = typeof b.raised_at === 'string' && ISO_WITH_OFFSET.test(b.raised_at) && !Number.isNaN(Date.parse(b.raised_at))
      ? b.raised_at
      : null;
    const battery = typeof b.battery_pct === 'number' && Number.isFinite(b.battery_pct) && b.battery_pct >= 0 && b.battery_pct <= 100
      ? Math.round(b.battery_pct)
      : null;
    return {
      ok: true,
      value: { action: 'raise', client_sos_id: b.client_sos_id.toLowerCase(), raised_at: raisedAt, battery_pct: battery, source: b.source, locations },
    };
  }
  if (b.action === 'update') {
    if (typeof b.sos_id !== 'string' || !UUID.test(b.sos_id)) return bad('sos_id must be a UUID.');
    return { ok: true, value: { action: 'update', sos_id: b.sos_id.toLowerCase(), locations } };
  }
  return bad('action must be "raise" or "update".');
}

/** The status object the phone shows (flat), from the RPC answer. */
export function statusBody(data: unknown): Record<string, unknown> | null {
  const d = firstRow<Record<string, unknown>>(data);
  if (!d || typeof d !== 'object' || typeof d.sos_id !== 'string') return null;
  const out: Record<string, unknown> = {
    ok: true,
    sos_id: d.sos_id,
    raised_at: d.raised_at ?? null,
    received_at: d.received_at ?? null,
    acknowledged: d.acknowledged === true,
    acknowledged_at: d.acknowledged_at ?? null,
    acknowledged_by_name: d.acknowledged_by_name ?? null,
    ack_note: d.ack_note ?? null,
    stored: typeof d.stored === 'number' ? d.stored : 0,
    rejected: typeof d.rejected === 'number' ? d.rejected : 0,
  };
  if (typeof d.created === 'boolean') out.created = d.created;
  if (typeof d.joined === 'boolean') out.joined = d.joined;
  return out;
}

function mapRpcError(e: { code?: string | null; message?: string | null }, gw: SosGateway, where: string): Reply {
  switch (e.code) {
    case '42501':
      return fail(403, 'not_allowed', 'This account cannot send an SOS.');
    case '22023':
      return fail(400, 'invalid_input', e.message ?? 'Invalid request.');
    case 'P0002':
      return fail(404, 'sos_unknown', 'This SOS is not known. Send a new SOS.');
    case 'PGRST301':
    case 'PGRST302':
    case 'PGRST303':
      return fail(401, 'unauthorized', 'Sign in again.');
    default:
      gw.logError(`${where} failed: ${e.code ?? 'unknown'}`);
      return internal();
  }
}

/** Device credential check (location_device_check of D89). ok -> profile id; otherwise the reply. */
export async function checkDevice(
  gw: SosGateway,
  deviceId: string,
  secret: string,
): Promise<{ ok: true; profileId: string } | { ok: false; reply: Reply }> {
  const chk = await gw.rpc('location_device_check', { p_device_id: deviceId, p_secret: secret });
  if (chk.error) {
    gw.logError(`location_device_check failed: ${chk.error.code ?? 'unknown'} device ${deviceId}`);
    return { ok: false, reply: internal() };
  }
  const row = firstRow<{ result?: string; profile_id?: string | null; retry_after_seconds?: number | null }>(chk.data);
  switch (row?.result) {
    case 'ok':
      if (typeof row.profile_id === 'string' && UUID.test(row.profile_id)) return { ok: true, profileId: row.profile_id };
      gw.logError(`location_device_check: ok without a profile for device ${deviceId}`);
      return { ok: false, reply: internal() };
    case 'device_unknown':
      return { ok: false, reply: fail(401, 'device_unknown', 'This phone is not recognised. Sign in again.') };
    case 'not_allowed':
      return { ok: false, reply: fail(403, 'not_allowed', 'This account cannot send an SOS.') };
    case 'device_locked':
      return { ok: false, reply: fail(429, 'device_locked', 'Too many failed attempts. Try again later.', { retryAfter: retrySeconds(row.retry_after_seconds, 3600) }) };
    case 'rate_limited':
      return { ok: false, reply: fail(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfter: retrySeconds(row.retry_after_seconds, 60) }) };
    default:
      gw.logError(`location_device_check: unexpected answer for device ${deviceId}`);
      return { ok: false, reply: internal() };
  }
}

/**
 * @param bearer the caller's user access token (already filtered: not the anon / publishable key), or null.
 */
export async function handleSos(
  method: string,
  bodyText: string,
  bearer: string | null,
  gw: SosGateway,
  limit: RateLimit,
  now: () => Date = () => new Date(),
): Promise<Reply> {
  if (method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.');
  if (tooLarge(bodyText, MAX_BODY_BYTES)) {
    return fail(413, 'payload_too_large', `The request is larger than ${MAX_BODY_BYTES / 1024} KB. Send fewer locations.`);
  }
  const b = parseJsonObject(bodyText);
  if (!b) return fail(400, 'invalid_body', 'Send a JSON object.');
  const cred = parseCredential(b);
  if (!cred.ok) return cred.reply;
  const parsed = parseSosRequest(b);
  if (!parsed.ok) return parsed.reply;
  const req = parsed.value;

  let result: RpcResult;
  let where: string;
  if (cred.value.kind === 'device') {
    const { device_id, secret } = cred.value;
    const wait = limit.take(`d:${device_id}`, 1, now().getTime());
    if (wait !== null) return fail(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfter: wait });
    const dev = await checkDevice(gw, device_id, secret);
    if (!dev.ok) return dev.reply;
    if (req.action === 'raise') {
      where = 'raise_sos_for_device';
      result = await gw.rpc(where, {
        p_profile_id: dev.profileId, p_device_id: device_id, p_client_sos_id: req.client_sos_id, p_raised_at: req.raised_at,
        p_battery: req.battery_pct, p_source: req.source, p_locations: req.locations,
      });
    } else {
      where = 'add_sos_locations_for_device';
      result = await gw.rpc(where, { p_profile_id: dev.profileId, p_device_id: device_id, p_sos_id: req.sos_id, p_locations: req.locations });
    }
  } else {
    if (!bearer) return fail(401, 'unauthorized', 'Send the device credential or sign in.');
    const uid = await gw.userId(bearer);
    if (!uid) return fail(401, 'unauthorized', 'Sign in again.');
    const wait = limit.take(`u:${uid}`, 1, now().getTime());
    if (wait !== null) return fail(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfter: wait });
    if (req.action === 'raise') {
      where = 'raise_sos';
      result = await gw.rpcAsUser(bearer, where, {
        p_client_sos_id: req.client_sos_id, p_raised_at: req.raised_at, p_battery: req.battery_pct, p_source: req.source,
        p_locations: req.locations,
      });
    } else {
      where = 'add_sos_locations';
      result = await gw.rpcAsUser(bearer, where, { p_sos_id: req.sos_id, p_locations: req.locations });
    }
  }
  if (result.error) return mapRpcError(result.error, gw, where);
  const body = statusBody(result.data);
  if (!body) {
    gw.logError(`${where}: answer without an SOS id`);
    return internal();
  }
  return { status: 200, body };
}
