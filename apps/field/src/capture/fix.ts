// D88: which phone location fixes may go on a camera photo (pure). A fix must be fresh and precise, else the shot
// goes without GPS ("No location"). The mock-provider flag rides along with the fix and is never shown to the operator.
import type { Gps } from '../outbox/types';

/** A fix older than this (by its own timestamp) is not used. */
export const MAX_FIX_AGE_MS = 120_000;
/** A fix less accurate than this (metres) is not used; unknown accuracy counts as rough. */
export const MAX_FIX_ACCURACY_M = 100;

/** The part of expo-location's LocationObject that is used (`mocked` is Android only). */
export interface LocationLike {
  coords: { latitude: number; longitude: number; accuracy?: number | null };
  timestamp?: number;
  mocked?: boolean;
}

export interface Fix {
  gps: Gps;
  /** ms since epoch, the location's own timestamp. */
  timestamp: number;
}

/** Keeps a location with its timestamp and mock flag; null when the coordinates are not usable numbers. */
export function fixFrom(loc: LocationLike | null | undefined): Fix | null {
  if (!loc || !loc.coords) return null;
  const { latitude, longitude, accuracy } = loc.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (typeof loc.timestamp !== 'number' || !Number.isFinite(loc.timestamp)) return null;
  const gps: Gps = {
    latitude,
    longitude,
    accuracy_m: typeof accuracy === 'number' && Number.isFinite(accuracy) ? Math.round(accuracy) : null,
    ...(typeof loc.mocked === 'boolean' ? { mocked: loc.mocked } : {}),
  };
  return { gps, timestamp: loc.timestamp };
}

/** True when the fix is fresh (<= 120 s old, not from the future by more than the age limit) and precise (<= 100 m). */
export function isUsableFix(fix: Fix | null | undefined, nowMs: number): fix is Fix {
  if (!fix) return false;
  const age = nowMs - fix.timestamp;
  if (!Number.isFinite(age) || age > MAX_FIX_AGE_MS || age < -MAX_FIX_AGE_MS) return false;
  const acc = fix.gps.accuracy_m;
  return typeof acc === 'number' && acc <= MAX_FIX_ACCURACY_M;
}

/** The fix for a shot (or null) and whether it came from a mock-location app. */
export function fixForShot(fix: Fix | null | undefined, nowMs: number): { gps: Gps | null; mocked: boolean } {
  if (!isUsableFix(fix, nowMs)) return { gps: null, mocked: false };
  return { gps: fix.gps, mocked: fix.gps.mocked === true };
}

export const WAITING_FOR_FIX_TEXT = 'Waiting for a precise location… Photos taken now go without it.';
