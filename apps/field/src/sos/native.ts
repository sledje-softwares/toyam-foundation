// Native adapter for the D90 SOS (thin, untested here: decisions live in ./status, ./job, ./sms). The native side is
// part of the local Expo module `modules/toyam-trail` (SosSender.kt, SosSms.kt, SosStore.kt, SosNotifications.kt).
// Missing module or an APK built before D90 (no `sendSos`) = `sosNative` is null: the JS path does everything except
// the SMS (no SMS without the native SmsManager).
import { requireOptionalNativeModule } from 'expo';
import { parseNativeSos } from './status';
import type { SosSnapshot, SosSource } from './types';

interface Subscription {
  remove(): void;
}

interface ToyamSosNative {
  configureSos(config: { smsNumber: string; openUrl?: string }): Promise<unknown>;
  sendSos(config: { source: SosSource }): Promise<unknown>;
  getSosStatus(): Promise<unknown>;
  sendSosSms(config: { number: string; body: string }): Promise<{ result?: string }>;
  addListener(event: 'onSos', cb: (s: unknown) => void): Subscription;
}

const native = requireOptionalNativeModule<ToyamSosNative>('ToyamTrail');
const hasSos = !!native && typeof native.sendSos === 'function' && typeof native.getSosStatus === 'function';

/** Result of one SMS try: the mobile network took it, or why not. */
export type SmsResult = 'sent' | 'failed' | 'no_permission' | 'unavailable';

export interface SosNative {
  /** SOS number (EXPO_PUBLIC_SOS_SMS_NUMBER; empty = SMS path off) and the deep link the status notification opens. */
  configure(smsNumber: string, openUrl?: string): Promise<SosSnapshot | null>;
  /**
   * The duty path (notification bar and in-app button on duty): stored, sent, SMS fallback, 1-minute fixes, all in
   * Kotlin. Rejects with code ERR_SOS_OFF_DUTY when the phone is not on duty: then use the JS path.
   */
  send(source: SosSource): Promise<SosSnapshot | null>;
  /** The phone's latest SOS (open, or acknowledged in the last 12 h), or null. Also resumes sending after a kill. */
  status(): Promise<SosSnapshot | null>;
  /** One SMS (works off duty too). */
  sendSms(number: string, body: string): Promise<SmsResult>;
  onStatus(cb: (s: SosSnapshot | null) => void): () => void;
}

const SMS_RESULTS: readonly SmsResult[] = ['sent', 'failed', 'no_permission', 'unavailable'];

export const sosNative: SosNative | null = native && hasSos
  ? {
      configure: async (smsNumber, openUrl) => parseNativeSos(await native.configureSos({ smsNumber, ...(openUrl ? { openUrl } : {}) })),
      send: async (source) => parseNativeSos(await native.sendSos({ source })),
      status: async () => parseNativeSos(await native.getSosStatus()),
      sendSms: async (number, body) => {
        const r = (await native.sendSosSms({ number, body }))?.result;
        return SMS_RESULTS.includes(r as SmsResult) ? (r as SmsResult) : 'failed';
      },
      onStatus: (cb) => {
        const sub = native.addListener('onSos', (s) => cb(parseNativeSos(s)));
        return () => sub.remove();
      },
    }
  : null;

/** The native refusal that means "not on duty: send it from JS". */
export const isOffDutyRefusal = (e: unknown): boolean =>
  !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'ERR_SOS_OFF_DUTY';
