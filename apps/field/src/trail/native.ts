// Native adapter for the D89 duty service (thin, untested here — decisions live in ./status and ./startFlow). The
// native module is the local Expo module `modules/toyam-trail` (a foreground service of type location). Missing
// module (Expo Go, web, an APK built before D89) = `trailNative` is null and the duty card is not shown.
import { requireOptionalNativeModule } from 'expo';
import { parseStatus } from './status';
import type { EndReason, TrailConfig, TrailStatus } from './types';

interface Subscription {
  remove(): void;
}

interface ToyamTrailNative {
  startDuty(config: TrailConfig & { alertUrl?: string }): Promise<unknown>;
  endDuty(reason: string | null, note: string | null): Promise<null>;
  getStatus(): Promise<unknown>;
  requestFixNow(): Promise<{ kind: string }>;
  flush(): Promise<unknown>;
  addListener(event: 'onStatus', cb: (s: unknown) => void): Subscription;
}

const native = requireOptionalNativeModule<ToyamTrailNative>('ToyamTrail');

export interface TrailNative {
  startDuty(config: TrailConfig & { alertUrl?: string }): Promise<TrailStatus>;
  /** reason / note go on the duty_end point (docs/25 "End duty") */
  endDuty(reason?: EndReason, note?: string): Promise<void>;
  getStatus(): Promise<TrailStatus>;
  /** "fix" | "no_fix" | "location_off" | "permission_off" | "off_duty" */
  requestFixNow(): Promise<string>;
  flush(): Promise<TrailStatus>;
  onStatus(cb: (s: TrailStatus) => void): () => void;
}

export const trailNative: TrailNative | null = native
  ? {
      startDuty: async (c) => parseStatus(await native.startDuty(c)),
      endDuty: async (reason, note) => { await native.endDuty(reason ?? null, note ?? null); },
      getStatus: async () => parseStatus(await native.getStatus()),
      requestFixNow: async () => (await native.requestFixNow()).kind,
      flush: async () => parseStatus(await native.flush()),
      onStatus: (cb) => {
        const sub = native.addListener('onStatus', (s) => cb(parseStatus(s)));
        return () => sub.remove();
      },
    }
  : null;

/**
 * Sign-out and remote sign-out end duty first (docs/25 "Sign-out"). Points already recorded are still sent by the
 * service with its own copy of the device credential. Never throws; no-op without the module or off duty.
 */
export async function endDutyForSignOut(): Promise<void> {
  if (!trailNative) return;
  try {
    const st = await trailNative.getStatus();
    if (st.onDuty) await trailNative.endDuty('signed_out');
  } catch {
    // signing out must not fail because of the trail
  }
}
