// THE server adapter of Toyam Alert: every RPC, table, column and channel name the app uses is in this file, so the
// names can be aligned with the server (migration 20261213100000_sos.sql, written in parallel from docs/26) in one
// place. The native module calls the edge function alert-device itself (modules/toyam-alarm AlarmClient.kt).
//
// Checked against supabase/migrations/20261213100000_sos.sql (2026-12-13):
//   register_alert_device(p_fcm_token, p_app_version) → jsonb { device_id, secret }    staff only (42501)
//   unregister_alert_device(p_device_id) → boolean                                    owner
//   active_sos() → table rows (open only)        } sos_id, profile_id, fe_name, fe_phone, raised_at, received_at,
//   sos_history(p_limit, p_before) → table rows  } battery_pct, source, acknowledged_at, acknowledged_by,
//                                                  acknowledged_by_name, ack_note, dispatch_count, locations (≤ 6)
//   acknowledge_sos(p_sos_id, p_note) → jsonb status { sos_id, raised_at, acknowledged, acknowledged_at,
//                                         acknowledged_by_name, ack_note, already_acknowledged }   orchestrator / admin
//   tables sos_alerts / sos_locations: staff select all (decision 7); both in the supabase_realtime publication;
//   profiles: staff select all.
// Checked against supabase/migrations/20261214200000_sos_sms_numbers.sql (decision 11, 2026-12-14):
//   sos_sms_senders() → table rows { profile_id, fe_name, e164 }   staff only: active field operators with a usable
//                                         phone (the native SMS receiver names the sender from it while offline)
// The native module forwards received SOS SMS itself: alert-device action "sms" (modules/toyam-alarm AlarmClient.kt).
// Answers are read by src/sos/parse.ts.
import type { RealtimeChannel } from '@supabase/supabase-js';
import { parseSenders, type SmsSender } from './sms/alerts';
import { parseRegistration, parseSos, parseSosList } from './sos/parse';
import type { Sos } from './sos/types';
import { supabase } from './lib/supabase';

export const RPC = {
  register: 'register_alert_device',
  unregister: 'unregister_alert_device',
  active: 'active_sos',
  history: 'sos_history',
  acknowledge: 'acknowledge_sos',
  smsSenders: 'sos_sms_senders',
} as const;

export const TABLE = { alerts: 'sos_alerts', locations: 'sos_locations', profiles: 'profiles' } as const;

const RECENT_LIMIT = 20;
const DETAIL_LOCATIONS = 20;

export type ServerError = { code: string | null; message: string };

type Answer<T> = { ok: true; value: T } | { ok: false; error: ServerError };

function fail(e: { code?: string | null; message?: string } | null | undefined): { ok: false; error: ServerError } {
  return { ok: false, error: { code: e?.code ?? null, message: e?.message ?? 'Unknown error' } };
}

export async function fetchProfile(userId: string): Promise<Answer<{ role: unknown; is_active: unknown; full_name: string | null }>> {
  const { data, error } = await supabase.from(TABLE.profiles).select('role, is_active, full_name').eq('id', userId).maybeSingle();
  if (error) return fail(error);
  if (!data) return { ok: true, value: { role: null, is_active: null, full_name: null } };
  const r = data as Record<string, unknown>;
  return { ok: true, value: { role: r.role, is_active: r.is_active, full_name: typeof r.full_name === 'string' ? r.full_name : null } };
}

export async function registerAlertDevice(fcmToken: string, appVersion: string): Promise<Answer<{ deviceId: string; secret: string }>> {
  const { data, error } = await supabase.rpc(RPC.register, { p_fcm_token: fcmToken, p_app_version: appVersion });
  if (error) return fail(error);
  const reg = parseRegistration(data);
  return reg ? { ok: true, value: reg } : fail({ code: 'bad_answer', message: 'register_alert_device answer not readable' });
}

export async function unregisterAlertDevice(deviceId: string): Promise<Answer<null>> {
  const { error } = await supabase.rpc(RPC.unregister, { p_device_id: deviceId });
  return error ? fail(error) : { ok: true, value: null };
}

/** open SOS, newest first */
export async function fetchActiveSos(): Promise<Answer<Sos[]>> {
  const { data, error } = await supabase.rpc(RPC.active);
  if (error) return fail(error);
  return { ok: true, value: parseSosList(data).filter((s) => s.acknowledgedAt === null) };
}

async function names(ids: string[]): Promise<Map<string, { full_name: string | null; phone: string | null }>> {
  const out = new Map<string, { full_name: string | null; phone: string | null }>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return out;
  const { data } = await supabase.from(TABLE.profiles).select('id, full_name, phone').in('id', unique);
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    if (typeof r.id === 'string') {
      out.set(r.id, {
        full_name: typeof r.full_name === 'string' ? r.full_name : null,
        phone: typeof r.phone === 'string' ? r.phone : null,
      });
    }
  }
  return out;
}

function withNames(row: Record<string, unknown>, people: Map<string, { full_name: string | null; phone: string | null }>) {
  const fe = typeof row.profile_id === 'string' ? people.get(row.profile_id) : undefined;
  const acker = typeof row.acknowledged_by === 'string' ? people.get(row.acknowledged_by) : undefined;
  return { ...row, fe: fe ?? {}, acker: acker ?? {} };
}

/** last 20 SOS (open and acknowledged), newest first, with their latest 6 locations */
export async function fetchRecentSos(): Promise<Answer<Sos[]>> {
  const { data, error } = await supabase.rpc(RPC.history, { p_limit: RECENT_LIMIT, p_before: null });
  if (error) return fail(error);
  return { ok: true, value: parseSosList(data) };
}

/** one SOS with its newest locations (alert screen, open or acknowledged) */
export async function fetchSos(id: string): Promise<Answer<Sos | null>> {
  const [alert, locs] = await Promise.all([
    supabase
      .from(TABLE.alerts)
      .select('id, profile_id, raised_at, battery_pct, acknowledged_at, acknowledged_by, ack_note')
      .eq('id', id)
      .maybeSingle(),
    supabase
      .from(TABLE.locations)
      .select('id, source, recorded_at, lat, lon, accuracy_m, mocked, battery_pct')
      .eq('sos_id', id)
      .order('recorded_at', { ascending: false })
      .limit(DETAIL_LOCATIONS),
  ]);
  if (alert.error) return fail(alert.error);
  if (!alert.data) return { ok: true, value: null };
  const row = alert.data as Record<string, unknown>;
  const people = await names([row.profile_id, row.acknowledged_by].filter((v): v is string => typeof v === 'string'));
  return { ok: true, value: parseSos(withNames(row, people), (locs.data ?? []) as unknown[]) };
}

export async function acknowledgeSos(id: string, note: string | null): Promise<Answer<Sos | null>> {
  const { data, error } = await supabase.rpc(RPC.acknowledge, { p_sos_id: id, p_note: note });
  if (error) return fail(error);
  return { ok: true, value: parseSosList(data)[0] ?? null };
}

/** Realtime: any change to an SOS or a new location. Returns the unsubscribe. */
export function subscribeSos(onChange: () => void): () => void {
  const channel: RealtimeChannel = supabase
    .channel('toyam-alert-sos')
    .on('postgres_changes', { event: '*', schema: 'public', table: TABLE.alerts }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: TABLE.locations }, onChange)
    .subscribe();
  return () => {
    void supabase.removeChannel(channel);
  };
}

/** The FE list for naming an SOS SMS sender while offline (decision 11). */
export async function fetchSmsSenders(): Promise<Answer<SmsSender[]>> {
  const { data, error } = await supabase.rpc(RPC.smsSenders);
  if (error) return fail(error);
  const list = parseSenders(data);
  return list ? { ok: true, value: list } : fail({ code: 'bad_answer', message: 'sos_sms_senders answer not readable' });
}
