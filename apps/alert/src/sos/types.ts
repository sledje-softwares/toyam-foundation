// Normalised SOS shapes used by the screens. Server rows are read by ./parse.ts (tolerant to the exact column names of
// the server, which was built in parallel: see README "Server names").

export interface SosLocation {
  /** client_point_id or row id */
  key: string;
  recordedAt: string;
  lat: number;
  lon: number;
  accuracyM: number | null;
  mocked: boolean;
  batteryPct: number | null;
  /** 'sos_fix' | 'trail' | 'update' | null */
  source: string | null;
}

export interface Sos {
  id: string;
  profileId: string | null;
  feName: string;
  fePhone: string | null;
  raisedAt: string;
  batteryPct: number | null;
  acknowledgedAt: string | null;
  acknowledgedByName: string | null;
  ackNote: string | null;
  /** newest first */
  locations: SosLocation[];
}

/** What the FCM data message (and the native ring call) carries: docs/26 sos-dispatch. */
export interface SosPayload {
  type: 'sos_ring' | 'sos_stop' | null;
  sosId: string;
  feName: string | null;
  raisedAt: string | null;
  lat: number | null;
  lon: number | null;
  accuracyM: number | null;
}
