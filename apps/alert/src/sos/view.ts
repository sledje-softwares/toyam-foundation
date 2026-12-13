// Alert screen and Recent list view models (docs/26 "Office phone" screen 3; design brief in README). Pure: tested in
// view.test.ts. The screen answers "who needs help, where, and has anyone answered?" in that order.
import { canAcknowledge, type Role } from '../lib/roles';
import { ago, clock, dayClock } from '../lib/time';
import { firstName, mapsUrl, telUrl } from './payload';
import type { Sos, SosLocation } from './types';

export interface LocationRow {
  key: string;
  /** first row: "Latest" and bigger */
  latest: boolean;
  /** "10:46 · 1 min ago" */
  when: string;
  /** "± 12 m" | null */
  accuracy: string | null;
  /** "Battery 34 %" | null */
  battery: string | null;
  /** "At the SOS" for the fix taken when the SOS was sent */
  label: string | null;
  fake: boolean;
  mapsUrl: string;
}

export type Bottom =
  | { kind: 'acknowledge' }
  | { kind: 'office'; text: string }
  | { kind: 'acknowledged'; text: string; note: string | null };

export interface AlertView {
  id: string;
  acknowledged: boolean;
  /** "SOS · Feroz Khan" */
  title: string;
  /** "Raised 10:41 · 3 min ago" */
  raised: string;
  call: { label: string; url: string } | null;
  locations: LocationRow[];
  /** shown instead of the list when there is no location */
  noLocation: string | null;
  bottom: Bottom;
}

export const OFFICE_WAIT_TEXT = 'Ringing until an orchestrator acknowledges.';
export const NO_LOCATION_TEXT = 'No location yet. Their phone sends one every minute while the SOS is open.';
export const ACK_NOTE_MAX = 500;

export function accuracyText(m: number | null): string | null {
  if (m === null) return null;
  if (m >= 1000) return `± ${(m / 1000).toFixed(m >= 10_000 ? 0 : 1)} km`;
  return `± ${Math.max(1, Math.round(m))} m`;
}

export function locationRow(l: SosLocation, latest: boolean, now: Date): LocationRow {
  const a = ago(l.recordedAt, now);
  return {
    key: l.key,
    latest,
    when: [dayClock(l.recordedAt, now), a].filter(Boolean).join(' · '),
    accuracy: accuracyText(l.accuracyM),
    battery: l.batteryPct === null ? null : `Battery ${l.batteryPct} %`,
    label: l.source === 'sos_fix' ? 'At the SOS' : null,
    fake: l.mocked,
    mapsUrl: mapsUrl(l.lat, l.lon),
  };
}

export function alertView(s: Sos, role: Role | null, now: Date = new Date()): AlertView {
  const acknowledged = s.acknowledgedAt !== null;
  const tel = telUrl(s.fePhone);
  let bottom: Bottom;
  if (acknowledged) {
    const by = s.acknowledgedByName ? `Acknowledged by ${firstName(s.acknowledgedByName)}` : 'Acknowledged';
    const at = dayClock(s.acknowledgedAt, now);
    bottom = { kind: 'acknowledged', text: at ? `${by} at ${at}` : by, note: s.ackNote };
  } else if (canAcknowledge(role)) {
    bottom = { kind: 'acknowledge' };
  } else {
    bottom = { kind: 'office', text: OFFICE_WAIT_TEXT };
  }
  return {
    id: s.id,
    acknowledged,
    title: `SOS · ${s.feName}`,
    raised: ['Raised ' + dayClock(s.raisedAt, now), ago(s.raisedAt, now)].filter(Boolean).join(' · '),
    call: tel ? { label: `Call ${firstName(s.feName)}`, url: tel } : null,
    locations: s.locations.map((l, i) => locationRow(l, i === 0, now)),
    noLocation: s.locations.length === 0 ? NO_LOCATION_TEXT : null,
    bottom,
  };
}

/** Note box: trimmed, ≤ 500 characters, null when empty (acknowledge_sos p_note). */
export function cleanNote(v: string): string | null {
  const t = v.trim().slice(0, ACK_NOTE_MAX);
  return t ? t : null;
}

export interface RecentRow {
  id: string;
  name: string;
  /** "12 Dec 10:41" */
  when: string;
  open: boolean;
  /** "Open" | "Acknowledged by Rahul" */
  state: string;
}

export function recentRow(s: Sos, now: Date = new Date()): RecentRow {
  const open = s.acknowledgedAt === null;
  return {
    id: s.id,
    name: s.feName,
    when: dayClock(s.raisedAt, now),
    open,
    state: open ? 'Open' : s.acknowledgedByName ? `Acknowledged by ${firstName(s.acknowledgedByName)}` : 'Acknowledged',
  };
}

/** Several open SOS: the switcher at the top of the alert screen ("Feroz Khan · 10:41"). */
export function switcher(open: Sos[], currentId: string): { id: string; label: string; current: boolean }[] {
  if (open.length < 2) return [];
  return open.map((s) => ({ id: s.id, label: `${s.feName} · ${clock(s.raisedAt)}`, current: s.id === currentId }));
}
