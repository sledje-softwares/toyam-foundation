// JS adapter for the local Expo module modules/toyam-alarm (API: modules/toyam-alarm/README.md). Thin on purpose:
// decisions live in src/setup/status.ts, src/alarm/registration.ts and src/sos/reconcile.ts (tested). Missing module
// (vitest, `expo export`, Expo Go, a build without the module) = `alarmNative` is null and Home says "This build cannot
// ring".
import { requireOptionalNativeModule } from 'expo';
import { parseNativeSetup, type NativeSetup } from '../setup/status';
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
  addListener(event: 'onRinging', cb: (s: unknown) => void): Subscription;
  addListener(event: 'onToken', cb: (s: unknown) => void): Subscription;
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
  onRinging(cb: (s: RingingState) => void): () => void;
  onToken(cb: (token: string) => void): () => void;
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
      onRinging: (cb) => {
        const sub = native.addListener('onRinging', (s) => cb(parseRinging(s)));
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
