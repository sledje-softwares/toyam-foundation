// D90 one SOS on its way (docs/26-sos.md "FE phone"): the state machine of the JS off-duty path, pure and tested. The
// native duty path (modules/toyam-trail SosSender.kt) follows the same rules; this file is their reference:
//
//   internet  raise at once; until the server confirms, retry every 15 s and at once when the network comes back;
//             after that send new fixes at once and poll (update with no locations) every 60 s until acknowledged.
//   SMS       only while the server has not confirmed: when there is no network at all, or 20 s after the raise, or
//             when the internet path is refused; one try at a time, again every 60 s until one is sent, at most 3.
//   fixes     (JS path, app open) a current fix at the SOS and one every minute while it is open.
//   stop      everything stops when an answer says acknowledged.
//
// Times are epoch ms. The job is saved (secure store) so a killed app carries on at the next open.
import { formatRecordedAt } from '../trail/point';
import { MAX_LOCATIONS_PER_REQUEST, RETRY_MS, type SosAnswer } from './api';
import type { SmsFix } from './sms';
import { CONFIRM_WAIT_MS } from './status';
import type { SmsBackup, SosLocation, SosSnapshot, SosSource } from './types';

/** Status poll while open and confirmed. */
export const POLL_MS = 60_000;
export const SMS_RETRY_MS = 60_000;
export const MAX_SMS = 3;
/** A fix every minute while the SOS is open (decision 6). */
export const FIX_EVERY_MS = 60_000;
/** How long the SOS fix may take (high accuracy). */
export const SOS_FIX_TIMEOUT_MS = 20_000;

export interface SosJob {
  clientSosId: string;
  source: SosSource;
  raisedAt: number;
  /** device time with offset, sent as raised_at */
  raisedAtIso: string;
  batteryPct: number | null;
  sosId: string | null;
  confirmedAt: number | null;
  acknowledgedAt: number | null;
  acknowledgedByName: string | null;
  ackNote: string | null;
  /** locations the server has not stored yet, newest kept (≤ 20) */
  pending: SosLocation[];
  /** newest fix, for the SMS body */
  lastFix: SmsFix | null;
  lastFixAt: number | null;
  lastFixTryAt: number | null;
  fixInFlight: boolean;
  lastSendAt: number | null;
  nextSendAt: number;
  sendInFlight: boolean;
  /** ids of the locations in the request in flight */
  inFlightIds: string[];
  smsCount: number;
  smsSentAt: number | null;
  smsLastTryAt: number | null;
  smsInFlight: boolean;
  blocked: 'unauthorized' | 'forbidden' | null;
}

export function newJob(p: {
  clientSosId: string; source: SosSource; now: number; nowIso: string; batteryPct: number | null; locations?: SosLocation[];
}): SosJob {
  return {
    clientSosId: p.clientSosId, source: p.source, raisedAt: p.now, raisedAtIso: p.nowIso, batteryPct: p.batteryPct,
    sosId: null, confirmedAt: null, acknowledgedAt: null, acknowledgedByName: null, ackNote: null,
    pending: capPending(p.locations ?? []), lastFix: null, lastFixAt: null, lastFixTryAt: null, fixInFlight: false,
    lastSendAt: null, nextSendAt: p.now, sendInFlight: false, inFlightIds: [],
    smsCount: 0, smsSentAt: null, smsLastTryAt: null, smsInFlight: false, blocked: null,
  };
}

/** An SOS never heard acknowledged stops being retried by the phone after this long (same as SosStore.open). */
export const OPEN_MAX_MS = 24 * 60 * 60_000;

/**
 * After an app restart nothing is in flight any more (the answers are lost): send again at once. An unacknowledged
 * SOS older than 24 h is dropped (the server still has it).
 */
export function restoreJob(raw: unknown, now: number): SosJob | null {
  if (!raw || typeof raw !== 'object') return null;
  const j = raw as SosJob;
  if (typeof j.clientSosId !== 'string' || typeof j.raisedAt !== 'number' || !Array.isArray(j.pending)) return null;
  if (j.acknowledgedAt === null && now - j.raisedAt > OPEN_MAX_MS) return null;
  return { ...j, sendInFlight: false, inFlightIds: [], fixInFlight: false, smsInFlight: false, nextSendAt: Math.min(j.nextSendAt ?? now, now) };
}

function capPending(list: readonly SosLocation[]): SosLocation[] {
  const byNewest = [...list].sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at));
  return byNewest.slice(0, MAX_LOCATIONS_PER_REQUEST);
}

export interface PlanEnv {
  /** false = no network at all; null = unknown */
  online: boolean | null;
  smsBackup: SmsBackup;
  /** the app is in the foreground (JS path: fixes only then) */
  appActive: boolean;
}

export interface SosPlan {
  send: 'raise' | 'update' | null;
  sms: boolean;
  fix: boolean;
}

export const NOTHING: SosPlan = { send: null, sms: false, fix: false };

export function planSos(j: SosJob, now: number, env: PlanEnv): SosPlan {
  if (j.acknowledgedAt !== null) return NOTHING;
  const send = !j.sendInFlight && j.blocked === null && env.online !== false && now >= j.nextSendAt
    ? (j.sosId ? 'update' : 'raise')
    : null;
  // no wait when the internet path cannot work: no network at all, or the server refused the credential
  const noInternet = env.online === false || j.blocked !== null;
  const sms = j.confirmedAt === null && env.smsBackup === 'on' && !j.smsInFlight && j.smsSentAt === null
    && j.smsCount < MAX_SMS && (noInternet || now - j.raisedAt >= CONFIRM_WAIT_MS)
    && (j.smsLastTryAt === null || now - j.smsLastTryAt >= SMS_RETRY_MS);
  const fix = env.appActive && !j.fixInFlight && (j.lastFixTryAt === null || now - j.lastFixTryAt >= FIX_EVERY_MS);
  return { send, sms, fix };
}

/** The request to make now and the job with it marked in flight. */
export function startSend(j: SosJob, now: number): { job: SosJob; kind: 'raise' | 'update'; locations: SosLocation[] } {
  const locations = capPending(j.pending);
  return {
    job: { ...j, sendInFlight: true, lastSendAt: now, inFlightIds: locations.map((l) => l.client_point_id) },
    kind: j.sosId ? 'update' : 'raise',
    locations,
  };
}

export function applyAnswer(j: SosJob, a: SosAnswer, now: number): SosJob {
  const sent = new Set(j.inFlightIds);
  const base: SosJob = { ...j, sendInFlight: false, inFlightIds: [] };
  switch (a.kind) {
    case 'ok': {
      const s = a.status;
      const pending = base.pending.filter((l) => !sent.has(l.client_point_id));
      const ackAt = s.acknowledged ? (s.acknowledged_at ? Date.parse(s.acknowledged_at) : NaN) : null;
      return {
        ...base,
        sosId: s.sos_id,
        confirmedAt: base.confirmedAt ?? now,
        acknowledgedAt: ackAt === null ? null : Number.isFinite(ackAt) ? ackAt : now,
        acknowledgedByName: s.acknowledged_by_name,
        ackNote: s.ack_note,
        pending,
        nextSendAt: pending.length > 0 ? now : now + POLL_MS,
      };
    }
    case 'retry':
      return { ...base, nextSendAt: now + a.retryMs };
    case 'reauth':
      // the provider refreshes the session before the next try
      return { ...base, nextSendAt: now + 2_000 };
    case 'blocked':
      return { ...base, blocked: a.reason };
    case 'unknown_sos':
      return { ...base, sosId: null, nextSendAt: now };
    case 'bad_request':
      return { ...base, pending: base.pending.filter((l) => !sent.has(l.client_point_id)), nextSendAt: now + RETRY_MS };
  }
}

/** The network is back: try the internet at once (not confirmed yet, or fixes waiting). */
export function onNetworkBack(j: SosJob, now: number): SosJob {
  if (j.acknowledgedAt !== null || j.sendInFlight) return j;
  if (j.confirmedAt !== null && j.pending.length === 0) return j;
  return { ...j, nextSendAt: Math.min(j.nextSendAt, now) };
}

export function startFix(j: SosJob, now: number): SosJob {
  return { ...j, fixInFlight: true, lastFixTryAt: now };
}

/** A fix arrived (or not: `loc` null). It goes into the next request; an update is due at once when confirmed. */
export function finishFix(j: SosJob, loc: SosLocation | null, now: number): SosJob {
  if (!loc) return { ...j, fixInFlight: false };
  const pending = capPending([...j.pending, loc]);
  return {
    ...j,
    fixInFlight: false,
    pending,
    lastFix: { lat: loc.lat, lon: loc.lon, accuracy_m: loc.accuracy_m ?? null, at: Date.parse(loc.recorded_at) },
    lastFixAt: now,
    nextSendAt: j.sosId && !j.sendInFlight ? Math.min(j.nextSendAt, now) : j.nextSendAt,
  };
}

export function startSms(j: SosJob, now: number): SosJob {
  return { ...j, smsInFlight: true, smsCount: j.smsCount + 1, smsLastTryAt: now };
}

/** `sent` = the mobile network took it (sent result OK); anything else is a failed try (retried after 60 s). */
export function finishSms(j: SosJob, result: string, now: number): SosJob {
  return { ...j, smsInFlight: false, smsSentAt: result === 'sent' ? (j.smsSentAt ?? now) : j.smsSentAt };
}

export function jobSnapshot(j: SosJob, smsBackup: SmsBackup): SosSnapshot {
  return {
    clientSosId: j.clientSosId, sosId: j.sosId, raisedAt: j.raisedAt, confirmedAt: j.confirmedAt,
    acknowledgedAt: j.acknowledgedAt, acknowledgedByName: j.acknowledgedByName, ackNote: j.ackNote,
    smsCount: j.smsCount, smsSentAt: j.smsSentAt, smsInFlight: j.smsInFlight, smsBackup,
    lastFixAt: j.lastFixAt, blocked: j.blocked, via: 'app',
  };
}

/** One location in the server's format; null when the coordinates are unusable. `offsetMinutes` east of UTC. */
export function sosLocation(p: {
  id: string; source: SosLocation['source']; at: number; offsetMinutes: number; lat: number; lon: number;
  accuracy?: number | null; mocked?: boolean | null; batteryPct?: number | null;
}): SosLocation | null {
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) return null;
  const loc: SosLocation = {
    client_point_id: p.id, source: p.source, recorded_at: formatRecordedAt(p.at, p.offsetMinutes), lat: p.lat, lon: p.lon,
  };
  if (typeof p.accuracy === 'number' && Number.isFinite(p.accuracy) && p.accuracy >= 0) loc.accuracy_m = p.accuracy;
  if (typeof p.mocked === 'boolean') loc.mocked = p.mocked;
  if (typeof p.batteryPct === 'number' && Number.isInteger(p.batteryPct) && p.batteryPct >= 0 && p.batteryPct <= 100) loc.battery_pct = p.batteryPct;
  return loc;
}
