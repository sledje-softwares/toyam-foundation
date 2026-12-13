// D90 emergency SOS from the field (docs/26-sos.md "FE phone (field app)"): types shared by the pure logic
// (./status.ts, ./job.ts, ./sms.ts, ./api.ts) and the native adapter (./native.ts).

/** One location as the `sos` edge function takes it (supabase/functions/sos/README.md "Location"). */
export interface SosLocation {
  /** uuid, idempotent per point */
  client_point_id: string;
  /** sos_fix = the fix taken at the SOS; trail = a D89 trail fix attached to the raise; update = the every-minute fix */
  source: 'sos_fix' | 'trail' | 'update';
  /** device time with offset ("2026-12-13T10:41:05.120+05:30") */
  recorded_at: string;
  lat: number;
  lon: number;
  accuracy_m?: number;
  mocked?: boolean;
  battery_pct?: number;
}

/** Who raised it: the notification-bar action (native, on duty) or the in-app button. ('sms' is server-side only.) */
export type SosSource = 'notification' | 'app';

/** Is the SMS backup usable: on, or why not. */
export type SmsBackup = 'on' | 'no_number' | 'no_permission' | 'unavailable';

/**
 * What the screen, the banner and the notification show: one SOS as the phone knows it (native duty path or the JS
 * off-duty path). Times are epoch ms.
 */
export interface SosSnapshot {
  clientSosId: string;
  /** server id once the internet path got through */
  sosId: string | null;
  raisedAt: number;
  /** first 200 from the server */
  confirmedAt: number | null;
  acknowledgedAt: number | null;
  acknowledgedByName: string | null;
  ackNote: string | null;
  /** SMS tried so far (max 3) */
  smsCount: number;
  /** an SMS was accepted by the mobile network (sent result OK) */
  smsSentAt: number | null;
  smsInFlight: boolean;
  smsBackup: SmsBackup;
  lastFixAt: number | null;
  /** the internet path cannot work (credential refused): only the SMS path is left */
  blocked: 'unauthorized' | 'forbidden' | null;
  /** native = the duty service (Kotlin); app = the JS off-duty path */
  via: 'native' | 'app';
}

/** The server's status object (200 answer of `sos`). */
export interface SosServerStatus {
  sos_id: string;
  acknowledged: boolean;
  acknowledged_at: string | null;
  acknowledged_by_name: string | null;
  ack_note: string | null;
  stored: number;
  rejected: number;
}
