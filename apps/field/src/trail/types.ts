// D89 FE location trail: types shared by the native adapter (./native.ts) and the pure logic (./status.ts, ./point.ts,
// ./startFlow.ts). Spec: docs/25-fe-location-trail.md "Phone (field app)".

/** Point kinds, as the edge function `location-trail` accepts them (docs/25 "Point format"). */
export const POINT_KINDS = [
  'duty_start', 'duty_end', 'duty_resumed', 'fix', 'no_fix', 'location_off', 'location_on', 'permission_off',
] as const;
export type PointKind = (typeof POINT_KINDS)[number];

/** One point as the phone sends it (phone → server). Location fields only on `fix`. */
export interface TrailPoint {
  client_point_id: string;
  kind: PointKind;
  /** device time with offset, e.g. "2026-12-11T10:40:02.123+05:30" */
  recorded_at: string;
  lat?: number;
  lon?: number;
  accuracy_m?: number;
  mocked?: boolean;
  battery_pct?: number;
  /** duty_end only: why the FE ended duty (asked when ending during a location problem; signed_out on sign-out) */
  end_reason?: EndReason;
  /** with end_reason 'other': the FE's words, 1–200 characters */
  end_note?: string;
}

/** Reasons the server stores on duty_end (docs/25 "End duty"). */
export const END_REASONS = ['work_finished', 'no_signal', 'other', 'signed_out'] as const;
export type EndReason = (typeof END_REASONS)[number];

/** Why the native service stopped by itself (null = it did not, or the FE ended duty). */
export type StoppedReason = 'unauthorized' | 'forbidden' | 'start_failed' | null;

/**
 * Live state of the duty service, from `ToyamTrail.getStatus()` and the `onStatus` event. Times are epoch ms.
 * `permission` and `locationEnabled` are read live when the status is built (not from the last point).
 */
export interface TrailStatus {
  /** the FE is on duty (persisted; survives kill and reboot) */
  onDuty: boolean;
  /** the foreground service is running in this process right now */
  running: boolean;
  /** duty start (the first duty_start of this duty; a resume keeps it) */
  since: number | null;
  lastKind: PointKind | null;
  lastPointAt: number | null;
  /** last `fix` point (any duty) */
  lastFixAt: number | null;
  /** last time the server accepted points */
  lastSentAt: number | null;
  /** points stored on the phone, not yet accepted */
  queued: number;
  locationEnabled: boolean;
  permission: 'granted' | 'denied';
  /** `no_fix` points in a row (reset by a fix) */
  noFixStreak: number;
  stoppedReason: StoppedReason;
}

export const OFF_STATUS: TrailStatus = {
  onDuty: false, running: false, since: null, lastKind: null, lastPointAt: null, lastFixAt: null, lastSentAt: null,
  queued: 0, locationEnabled: true, permission: 'granted', noFixStreak: 0, stoppedReason: null,
};

/** What `startDuty` hands the native service (persisted natively; the secret is encrypted with the Android Keystore). */
export interface TrailConfig {
  /** EXPO_PUBLIC_SUPABASE_URL (the service posts to `${url}/functions/v1/location-trail`) */
  url: string;
  /** EXPO_PUBLIC_SUPABASE_ANON_KEY, sent as the `apikey` header like every other function call */
  anonKey: string;
  /** device credential (D43, src/outbox/device.ts) */
  deviceId: string;
  secret: string;
  /** true: app-open restart of a duty that is on but whose service is gone → records `duty_resumed`, not `duty_start` */
  resumed?: boolean;
}

/** The three states that make the duty card and the alert speak up. */
export type DutyProblem = 'location_off' | 'permission_off' | 'no_fix';
