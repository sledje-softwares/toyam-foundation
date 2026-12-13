// D89 duty card, alert and app-open decisions (pure: no React Native imports). Wording is the spec's
// (docs/25-fe-location-trail.md "Duty card", "While on duty"); the card answers at a glance "is my location being shared,
// is anything wrong".
import { formatDmy, formatTime24 } from '../ui-logic/dates';
import { OFF_STATUS, POINT_KINDS, type DutyProblem, type EndReason, type PointKind, type StoppedReason, type TrailStatus } from './types';

// ------------------------------------------------------------------ bridge parsing

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Defensive read of the native status map (an older / newer build may send fewer or more keys). */
export function parseStatus(raw: unknown): TrailStatus {
  if (!raw || typeof raw !== 'object') return OFF_STATUS;
  const r = raw as Record<string, unknown>;
  const kind = typeof r.lastKind === 'string' && (POINT_KINDS as readonly string[]).includes(r.lastKind) ? (r.lastKind as PointKind) : null;
  const stopped = r.stoppedReason === 'unauthorized' || r.stoppedReason === 'forbidden' || r.stoppedReason === 'start_failed'
    ? (r.stoppedReason as StoppedReason) : null;
  return {
    onDuty: r.onDuty === true,
    running: r.running === true,
    since: num(r.since),
    lastKind: kind,
    lastPointAt: num(r.lastPointAt),
    lastFixAt: num(r.lastFixAt),
    lastSentAt: num(r.lastSentAt),
    queued: Math.max(0, Math.floor(num(r.queued) ?? 0)),
    locationEnabled: r.locationEnabled !== false,
    permission: r.permission === 'denied' ? 'denied' : 'granted',
    noFixStreak: Math.max(0, Math.floor(num(r.noFixStreak) ?? 0)),
    stoppedReason: stopped,
  };
}

// ------------------------------------------------------------------ problem

/** No location could be recorded this many ticks in a row → problem (spec: "two no_fix in a row"). */
export const NO_FIX_PROBLEM_STREAK = 2;

/**
 * The problem the FE has to act on, or null. Only while on duty. Permission first (the location switch does not help
 * without it), then location services, then repeated `no_fix`.
 */
export function dutyProblem(st: TrailStatus): DutyProblem | null {
  if (!st.onDuty) return null;
  if (st.permission !== 'granted') return 'permission_off';
  if (!st.locationEnabled) return 'location_off';
  if (st.noFixStreak >= NO_FIX_PROBLEM_STREAK) return 'no_fix';
  return null;
}

/** App open / brought back: restart a duty whose service Android stopped (records `duty_resumed`). */
export function shouldRestart(st: TrailStatus): boolean {
  return st.onDuty && !st.running && st.permission === 'granted';
}

/** App open off duty with points left on the phone (End duty ran out of time, or the network was down): send them. */
export function shouldFlush(st: TrailStatus): boolean {
  return !st.running && st.queued > 0;
}

// ------------------------------------------------------------------ card

export type CardAction = 'start' | 'end' | 'turn_on_location' | 'open_settings' | 'try_again';

export interface DutyCardView {
  /** off = neutral card, ok = green mark, warn = amber (no fix), alert = red (location / permission off) */
  tone: 'off' | 'ok' | 'warn' | 'alert';
  title: string;
  body: string;
  /** the card's one strong action */
  primary: { action: CardAction; label: string; variant: 'primary' | 'secondary' };
  /** "End duty" as a quiet second action while a problem holds the primary slot */
  quietEnd: boolean;
  a11y: string;
}

const sameIstDay = (a: number, b: number) => formatDmy(a) === formatDmy(b);

/** "09:12", or "10 Dec, 09:12" when the time is not today (a duty left on overnight). */
export function dutyTime(at: number, now: number): string {
  if (sameIstDay(at, now)) return formatTime24(at);
  const [d, m] = formatDmy(at).split('/');
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1] ?? '';
  return `${Number(d)} ${month}, ${formatTime24(at)}`;
}

const waiting = (n: number) => (n > 0 ? `${n} waiting to send` : '');
const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');

/**
 * The duty card. `blocked` = the last Start duty stopped at the location permission ("Location permission needed").
 */
export function dutyCardView(st: TrailStatus, now: number, blocked: 'permission' | null = null): DutyCardView {
  if (!st.onDuty) {
    if (blocked === 'permission') {
      const body = join('Your location is not shared.', waiting(st.queued));
      return {
        tone: 'warn', title: 'Location permission needed', body,
        primary: { action: 'open_settings', label: 'Open settings', variant: 'primary' }, quietEnd: false,
        a11y: `Location permission needed. ${body}`,
      };
    }
    const body = join('Your location is not shared.', waiting(st.queued));
    return {
      tone: 'off', title: 'Off duty', body,
      primary: { action: 'start', label: 'Start duty', variant: 'primary' }, quietEnd: false,
      a11y: `Off duty. ${body}`,
    };
  }
  const problem = dutyProblem(st);
  if (problem === 'permission_off') {
    const body = join('The office cannot see your route.', waiting(st.queued));
    return {
      tone: 'alert', title: 'Location permission removed', body,
      primary: { action: 'open_settings', label: 'Open settings', variant: 'primary' }, quietEnd: true,
      a11y: `Location permission removed. ${body}`,
    };
  }
  if (problem === 'location_off') {
    const body = join('The office cannot see your route.', waiting(st.queued));
    return {
      tone: 'alert', title: 'Location is off', body,
      primary: { action: 'turn_on_location', label: 'Turn on location', variant: 'primary' }, quietEnd: true,
      a11y: `Location is off. ${body}`,
    };
  }
  if (problem === 'no_fix') {
    // since the last fix of this duty; none yet → since the duty started
    const from = st.lastFixAt !== null && st.since !== null && st.lastFixAt >= st.since ? st.lastFixAt : st.since;
    const body = join(from !== null ? `Since ${dutyTime(from, now)}` : '', waiting(st.queued));
    return {
      tone: 'warn', title: 'Could not get your location', body,
      primary: { action: 'try_again', label: 'Try again', variant: 'primary' }, quietEnd: true,
      a11y: `Could not get your location. ${body}`,
    };
  }
  const title = st.since !== null ? `On duty since ${dutyTime(st.since, now)}` : 'On duty';
  // a send from an earlier duty is not news about this one
  const sent = st.lastSentAt !== null && (st.since === null || st.lastSentAt >= st.since) ? `Location sent ${dutyTime(st.lastSentAt, now)}` : '';
  const body = join(sent || (st.queued > 0 ? '' : 'Getting your location…'), waiting(st.queued));
  return {
    tone: 'ok', title, body,
    primary: { action: 'end', label: 'End duty', variant: 'secondary' }, quietEnd: false,
    a11y: `${title}. ${body}`,
  };
}

export const END_DUTY_CONFIRM = {
  title: 'End duty?',
  body: 'Your location stops being shared.',
  confirmLabel: 'End duty',
  cancelLabel: 'Stay on duty',
} as const;

// ------------------------------------------------------------------ end duty during a location problem

/**
 * Ending duty while a location problem shows asks why (user decision 2026-12-13): the answer goes next to the duty end
 * on the office map. A plain End duty (no problem) keeps the simple confirm.
 */
export function needsEndReason(st: TrailStatus): boolean {
  return st.onDuty && dutyProblem(st) !== null;
}

export const END_REASON_SHEET = {
  title: 'Why are you ending duty?',
  body: 'Your location is not being recorded right now. The office sees your answer next to the end of duty.',
  options: [
    { reason: 'work_finished', label: 'Work finished for today' },
    { reason: 'no_signal', label: 'No signal here' },
    { reason: 'other', label: 'Other reason' },
  ] as const satisfies readonly { reason: Exclude<EndReason, 'signed_out'>; label: string }[],
  notePlaceholder: 'Write the reason',
  confirmLabel: 'End duty',
  cancelLabel: 'Stay on duty',
} as const;

export const END_NOTE_MAX = 200;

/** The end-duty answer to send, or null while it is not complete ("Other" needs a note). */
export function endReasonAnswer(reason: EndReason | null, note: string): { reason: EndReason; note?: string } | null {
  if (!reason) return null;
  if (reason !== 'other') return { reason };
  const n = note.trim().slice(0, END_NOTE_MAX);
  return n ? { reason, note: n } : null;
}

export const NOTIFICATIONS_OFF_WARNING = 'Turn on notifications to be told when location goes off.';

// ------------------------------------------------------------------ alert (on-screen modal)

export type AlertAction = 'turn_on_location' | 'open_settings' | 'try_again' | 'location_settings';

export interface DutyAlertView {
  problem: DutyProblem;
  title: string;
  body: string;
  primary: { action: AlertAction; label: string };
  secondary: { action: AlertAction; label: string } | null;
}

export function dutyAlertView(problem: DutyProblem): DutyAlertView {
  if (problem === 'no_fix') {
    return {
      problem, title: 'Could not get your location', body: 'Go under open sky and keep location on.',
      primary: { action: 'try_again', label: 'Try again' },
      secondary: { action: 'location_settings', label: 'Location settings' },
    };
  }
  if (problem === 'permission_off') {
    return {
      problem, title: 'Location permission removed', body: 'You are on duty. The office cannot see your route.',
      primary: { action: 'open_settings', label: 'Open settings' }, secondary: null,
    };
  }
  return {
    problem, title: 'Location is off', body: 'You are on duty. The office cannot see your route.',
    primary: { action: 'turn_on_location', label: 'Turn on location' }, secondary: null,
  };
}

export interface AlertState {
  visible: boolean;
  /** problem when the alert was last decided (a new problem while the app is open shows it again) */
  problem: DutyProblem | null;
}

export type AlertEvent =
  /** the app was opened or brought back to the foreground */
  | { type: 'foreground'; problem: DutyProblem | null }
  /** a status change while the app is in the foreground */
  | { type: 'status'; problem: DutyProblem | null }
  /** the "Location is off" notification was tapped (deep link) */
  | { type: 'open'; problem: DutyProblem | null }
  | { type: 'dismiss' };

export const ALERT_HIDDEN: AlertState = { visible: false, problem: null };

/**
 * The alert comes back every time the app returns to the foreground while the problem lasts; while the app is open it
 * shows when a (different) problem starts and hides by itself when the problem is gone. "Not now" hides it until the
 * next foreground or a new problem.
 */
export function nextAlert(prev: AlertState, e: AlertEvent): AlertState {
  switch (e.type) {
    case 'dismiss':
      return { visible: false, problem: prev.problem };
    case 'foreground':
    case 'open':
      return { visible: e.problem !== null, problem: e.problem };
    case 'status':
      if (e.problem === null) return ALERT_HIDDEN;
      if (e.problem !== prev.problem) return { visible: true, problem: e.problem };
      return prev;
  }
}
