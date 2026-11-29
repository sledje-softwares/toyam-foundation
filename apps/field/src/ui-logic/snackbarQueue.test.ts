import { describe, expect, it } from 'vitest';
import {
  defaultSnackDuration, initialSnackState, MAX_QUEUE, screenReaderDuration, snackAnnouncement, snackReducer,
  type SnackAction, type SnackState,
} from './snackbarQueue.ts';

const run = (actions: SnackAction[], s: SnackState = initialSnackState) => actions.reduce(snackReducer, s);
const show = (message: string, kind?: 'success' | 'info' | 'warning' | 'error'): SnackAction => ({ type: 'show', input: { message, kind } });

describe('snackbar queue', () => {
  it('shows the first at once and queues the rest in order', () => {
    const s = run([show('a'), show('b'), show('c')]);
    expect(s.current?.message).toBe('a');
    expect(s.queue.map((q) => q.message)).toEqual(['b', 'c']);
    const n = snackReducer(s, { type: 'dismiss' });
    expect(n.current?.message).toBe('b');
    expect(run([{ type: 'dismiss' }, { type: 'dismiss' }], n).current).toBeNull();
  });
  it('fills defaults', () => {
    const s = run([show('x')]);
    expect(s.current).toMatchObject({ kind: 'info', duration: 3500, haptic: false, id: 1 });
    const e = run([show('y', 'error')]);
    expect(e.current).toMatchObject({ kind: 'error', duration: 6000, haptic: true });
    const custom = run([{ type: 'show', input: { message: 'z', duration: 0, haptic: false, kind: 'success' } }]);
    expect(custom.current).toMatchObject({ duration: 0, haptic: false });
  });
  it('ignores blank and duplicate messages', () => {
    const s = run([show('  '), show('same'), show('same'), show('other'), show('other')]);
    expect(s.current?.message).toBe('same');
    expect(s.queue.map((q) => q.message)).toEqual(['other']);
    // same text with another kind is a different message
    expect(run([show('same', 'error')], s).queue).toHaveLength(2);
  });
  it('caps the queue and drops info before errors', () => {
    const s = run([show('now'), show('e1', 'error'), show('i1'), show('i2'), show('i3')]);
    expect(s.queue).toHaveLength(MAX_QUEUE);
    expect(s.queue.map((q) => q.message)).toEqual(['e1', 'i2', 'i3']);
    const errs = run([show('now'), show('e1', 'error'), show('e2', 'error'), show('e3', 'error'), show('e4', 'error')]);
    expect(errs.queue.map((q) => q.message)).toEqual(['e2', 'e3', 'e4']);
  });
  it('dismiss by id: current advances, a queued one is dropped, unknown is a no-op', () => {
    const s = run([show('a'), show('b'), show('c')]);
    const dropB = snackReducer(s, { type: 'dismiss', id: 2 });
    expect(dropB.current?.message).toBe('a');
    expect(dropB.queue.map((q) => q.message)).toEqual(['c']);
    expect(snackReducer(s, { type: 'dismiss', id: 1 }).current?.message).toBe('b');
    expect(snackReducer(initialSnackState, { type: 'dismiss' })).toBe(initialSnackState);
    expect(snackReducer(s, { type: 'clear' })).toMatchObject({ current: null, queue: [] });
  });
  it('durations and announcements', () => {
    expect(defaultSnackDuration('warning', false)).toBe(5000);
    expect(defaultSnackDuration('info', true)).toBe(6000);
    expect(screenReaderDuration(3500, true)).toBe(10_000);
    expect(screenReaderDuration(6000, true)).toBe(12_000);
    expect(screenReaderDuration(3500, false)).toBe(3500);
    expect(screenReaderDuration(0, true)).toBe(0);
    expect(snackAnnouncement({ message: 'Not sent', kind: 'error', action: { label: 'Retry', onPress: () => {} } }))
      .toBe('Error: Not sent. Retry available.');
    expect(snackAnnouncement({ message: 'Sent', kind: 'success' })).toBe('Sent');
  });
});
