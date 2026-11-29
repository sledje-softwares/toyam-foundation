// Snackbar queue: one visible at a time, the rest wait in order. Pure reducer, used by src/ui/Snackbar.tsx.

export type SnackKind = 'success' | 'info' | 'warning' | 'error';

export interface SnackInput {
  message: string;
  kind?: SnackKind;
  action?: { label: string; onPress: () => void };
  /** ms on screen; default by kind (longer for errors and when there is an action). 0 = until dismissed. */
  duration?: number;
  /** play a haptic when it appears; default: yes for success / warning / error, no for info */
  haptic?: boolean;
}

export interface Snack {
  id: number;
  message: string;
  kind: SnackKind;
  action?: { label: string; onPress: () => void };
  duration: number;
  haptic: boolean;
}

export interface SnackState { current: Snack | null; queue: Snack[]; nextId: number }

export type SnackAction =
  | { type: 'show'; input: SnackInput }
  | { type: 'dismiss'; id?: number }
  | { type: 'clear' };

export const MAX_QUEUE = 3;
export const initialSnackState: SnackState = { current: null, queue: [], nextId: 1 };

/** Default time on screen: enough to read outdoors; errors and actions stay longer. */
export function defaultSnackDuration(kind: SnackKind, hasAction: boolean): number {
  const base = kind === 'error' ? 6000 : kind === 'warning' ? 5000 : 3500;
  return hasAction ? Math.max(base, 6000) : base;
}

const same = (a: Snack | null | undefined, msg: string, kind: SnackKind) => !!a && a.message === msg && a.kind === kind;

export function snackReducer(state: SnackState, a: SnackAction): SnackState {
  switch (a.type) {
    case 'show': {
      const message = a.input.message.trim();
      if (!message) return state;
      const kind = a.input.kind ?? 'info';
      // the same message already showing or waiting: do not stack it again
      if (same(state.current, message, kind) || state.queue.some((q) => same(q, message, kind))) return state;
      const snack: Snack = {
        id: state.nextId, message, kind, action: a.input.action,
        duration: a.input.duration ?? defaultSnackDuration(kind, !!a.input.action),
        haptic: a.input.haptic ?? kind !== 'info',
      };
      if (!state.current) return { ...state, current: snack, nextId: state.nextId + 1 };
      // keep the newest MAX_QUEUE waiting; errors are never dropped in favour of info
      let queue = [...state.queue, snack];
      while (queue.length > MAX_QUEUE) {
        const drop = queue.findIndex((q) => q.kind !== 'error');
        queue = queue.filter((_, i) => i !== (drop === -1 ? 0 : drop));
      }
      return { ...state, queue, nextId: state.nextId + 1 };
    }
    case 'dismiss': {
      if (!state.current) return state;
      if (a.id !== undefined && a.id !== state.current.id) {
        return { ...state, queue: state.queue.filter((q) => q.id !== a.id) };
      }
      const [next, ...rest] = state.queue;
      return { ...state, current: next ?? null, queue: rest };
    }
    case 'clear':
      return { ...state, current: null, queue: [] };
  }
}

/** Text for screen readers when a snack appears. */
export function snackAnnouncement(s: Pick<Snack, 'message' | 'kind' | 'action'>): string {
  const prefix = s.kind === 'error' ? 'Error: ' : s.kind === 'warning' ? 'Warning: ' : '';
  return `${prefix}${s.message}${s.action ? `. ${s.action.label} available.` : ''}`;
}

/** With a screen reader on, give people time to hear the message and reach the action (at least 10 s). */
export function screenReaderDuration(ms: number, screenReader: boolean): number {
  if (ms <= 0) return ms;
  return screenReader ? Math.max(ms * 2, 10_000) : ms;
}
