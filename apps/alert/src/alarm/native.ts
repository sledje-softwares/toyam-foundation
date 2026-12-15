// JS adapter for the local Expo module modules/toyam-alarm (API: modules/toyam-alarm/README.md). Thin on purpose:
// decisions live in src/setup/status.ts, src/alarm/registration.ts and src/sos/reconcile.ts (tested). Missing module
// (vitest, `expo export`, Expo Go, a build without the module) = `alarmNative` is null and Home says "This build cannot
// ring".
import { requireOptionalNativeModule } from 'expo';
import { parseNativeSetup, type NativeSetup } from '../setup/status';
import { parseSmsAlerts, type SmsAlert, type SmsSender } from '../sms/alerts';
import { parseCredential, type StoredCredential } from './registration';
import { parseRinging, type RingingState } from './ringing';

export type { RingingState };

interface Subscription {
  remove(): void;
}

export type SettingsKind = 'notifications' | 'channel' | 'full_screen' | 'battery' | 'app';

interface ToyamAlarmNative {
  getToken(): Promise<string | null>;
  setCredential(c: { deviceId: string; secret: string; url: string; anonKey: string; token?: string; profileId?: string }): Promise<null>;
  getCredential(): Promise<unknown>;
  clearCredential(): Promise<null>;
  getSetup(): Promise<unknown>;
  openSettings(kind: SettingsKind): Promise<boolean>;
  testRing(seconds: number): Promise<null>;
  ring(payload: Record<string, string>): Promise<null>;
  acknowledged(ids: string[]): Promise<null>;
  getRinging(): Promise<unknown>;
  setShowOverLockScreen(on: boolean): Promise<null>;
  setCanAcknowledge?(can: boolean): Promise<null>;
  checkAckToken?(config: { id: string; token: string }): Promise<boolean>;
  // decision 11 (absent in a build before it: then the SMS calls are no-ops)
  setSmsSenders?(config: { senders: SmsSender[] }): Promise<null>;
  getSmsAlerts?(): Promise<unknown>;
  flushSms?(): Promise<unknown>;
  forwardSms?(shortId: string): Promise<unknown>;
  acknowledgeSmsOffline?(config: { shortId: string; note: string | null }): Promise<unknown>;
  smsAckSent?(config: { shortId: string; acknowledged: boolean }): Promise<null>;
  addListener(event: 'onRinging', cb: (s: unknown) => void): Subscription;
  addListener(event: 'onToken', cb: (s: unknown) => void): Subscription;
  addListener(event: 'onSms', cb: (s: unknown) => void): Subscription;
}

const native = requireOptionalNativeModule<ToyamAlarmNative>('ToyamAlarm');

export interface AlarmNative {
  getToken(): Promise<string | null>;
  setCredential(c: { deviceId: string; secret: string; url: string; anonKey: string; token: string; profileId: string }): Promise<void>;
  getCredential(): Promise<StoredCredential | null>;
  clearCredential(): Promise<void>;
  getSetup(): Promise<NativeSetup | null>;
  openSettings(kind: SettingsKind): Promise<boolean>;
  testRing(seconds?: number): Promise<void>;
  ring(payload: Record<string, string>): Promise<void>;
  acknowledged(ids: string[]): Promise<void>;
  getRinging(): Promise<RingingState>;
  setShowOverLockScreen(on: boolean): Promise<void>;
  /** orchestrator / admin signed in: the alarm notification gets its Acknowledge action */
  setCanAcknowledge(can: boolean): Promise<void>;
  /** the ?ack= token of an opened link is from this phone's own notification action for that SOS */
  checkAckToken(id: string, token: string): Promise<boolean>;
  onRinging(cb: (s: RingingState) => void): () => void;
  onToken(cb: (token: string) => void): () => void;
  /** this build receives SOS SMS (decision 11) */
  sms: boolean;
  setSmsSenders(senders: SmsSender[]): Promise<void>;
  getSmsAlerts(): Promise<SmsAlert[]>;
  /** forward every queued SMS now; the queue afterwards */
  flushSms(): Promise<SmsAlert[]>;
  /** forward one SMS now (before sending its acknowledgement) */
  forwardSms(shortId: string): Promise<{ ok: boolean; sosId: string | null; outcome: string | null; acknowledged: boolean }>;
  /** orchestrator / admin, offline: stop this phone's ring, queue the acknowledgement */
  acknowledgeSmsOffline(shortId: string, note: string | null): Promise<void>;
  smsAckSent(shortId: string, acknowledged: boolean): Promise<void>;
  /** the SMS queue changed, or the network came back */
  onSms(cb: () => void): () => void;
}

export const alarmNative: AlarmNative | null = native
  ? {
      getToken: () => native.getToken(),
      setCredential: async (c) => { await native.setCredential(c); },
      getCredential: async () => parseCredential(await native.getCredential()),
      clearCredential: async () => { await native.clearCredential(); },
      getSetup: async () => parseNativeSetup(await native.getSetup()),
      openSettings: (kind) => native.openSettings(kind),
      testRing: async (seconds = 5) => { await native.testRing(seconds); },
      ring: async (p) => { await native.ring(p); },
      acknowledged: async (ids) => { if (ids.length) await native.acknowledged(ids); },
      getRinging: async () => parseRinging(await native.getRinging()),
      setShowOverLockScreen: async (on) => { await native.setShowOverLockScreen(on); },
      setCanAcknowledge: async (can) => { await native.setCanAcknowledge?.(can); },
      checkAckToken: async (id, token) => (await native.checkAckToken?.({ id, token })) === true,
      onRinging: (cb) => {
        const sub = native.addListener('onRinging', (s) => cb(parseRinging(s)));
        return () => sub.remove();
      },
      sms: typeof native.getSmsAlerts === 'function',
      setSmsSenders: async (senders) => { await native.setSmsSenders?.({ senders }); },
      getSmsAlerts: async () => parseSmsAlerts(await native.getSmsAlerts?.()),
      flushSms: async () => parseSmsAlerts(await native.flushSms?.()),
      forwardSms: async (shortId) => {
        const r = ((await native.forwardSms?.(shortId)) ?? {}) as Record<string, unknown>;
        return {
          ok: r.ok === true,
          sosId: typeof r.sosId === 'string' ? r.sosId.toLowerCase() : null,
          outcome: typeof r.outcome === 'string' ? r.outcome : null,
          acknowledged: r.acknowledged === true,
        };
      },
      acknowledgeSmsOffline: async (shortId, note) => { await native.acknowledgeSmsOffline?.({ shortId, note }); },
      smsAckSent: async (shortId, acknowledged) => { await native.smsAckSent?.({ shortId, acknowledged }); },
      onSms: (cb) => {
        if (typeof native.getSmsAlerts !== 'function') return () => undefined;
        const sub = native.addListener('onSms', () => cb());
        return () => sub.remove();
      },
      onToken: (cb) => {
        const sub = native.addListener('onToken', (s) => {
          const t = s && typeof s === 'object' ? (s as Record<string, unknown>).token : null;
          if (typeof t === 'string') cb(t);
        });
        return () => sub.remove();
      },
    }
  : null;
