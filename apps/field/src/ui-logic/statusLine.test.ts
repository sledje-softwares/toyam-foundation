import { describe, expect, it } from 'vitest';
import type { ItemState, OutboxItem } from '../outbox';
import { NO_SIGNAL_LINE, statusLine, syncCard } from './statusLine';

const item = (state: ItemState, files = 1): Pick<OutboxItem, 'state' | 'files'> => ({
  state, files: Array.from({ length: files }, () => ({}) as OutboxItem['files'][number]),
});

describe('status line', () => {
  it('everything sent (stored / processed items do not count)', () => {
    const v = statusLine({ online: true, items: [item('stored', 2), item('processed'), item('seen')], sending: null });
    expect(v).toMatchObject({ kind: 'sent', tone: 'done', icon: 'check', text: 'Everything sent', allSent: true, waiting: 0, failed: 0 });
    expect(statusLine({ online: false, items: [], sending: null }).kind).toBe('sent');
  });
  it('offline: waiting for signal, counts files, a text message counts as one', () => {
    const v = statusLine({ online: false, items: [item('queued', 2), item('queued', 0)], sending: null });
    expect(v).toMatchObject({ kind: 'offline', tone: 'needs', icon: 'wifi-off', text: '3 waiting for signal', waiting: 3 });
  });
  it('online and queued: waiting to send', () => {
    expect(statusLine({ online: true, items: [item('queued')], sending: null })).toMatchObject({ kind: 'waiting', text: '1 waiting to send', icon: 'clock' });
  });
  it('sending k of n', () => {
    const v = statusLine({ online: true, items: [item('uploading', 3)], sending: { k: 2, n: 5 } });
    expect(v).toMatchObject({ kind: 'sending', tone: 'info', icon: 'upload', text: 'Sending 2 of 5' });
    expect(statusLine({ online: true, items: [item('uploading')], sending: { k: 9, n: 5 } }).text).toBe('Sending 5 of 5');
  });
  it('held items are "not sent" (red) and win over the rest', () => {
    const v = statusLine({ online: false, items: [item('held', 1), item('queued', 2)], sending: null });
    expect(v).toMatchObject({ kind: 'failed', tone: 'late', icon: 'alert', text: '1 not sent · 2 waiting', failed: 1, waiting: 2, allSent: false });
    expect(statusLine({ online: true, items: [item('held', 2)], sending: { k: 0, n: 2 } }).text).toBe('2 not sent');
  });
  it('sending with nothing pending is all sent', () => {
    expect(statusLine({ online: true, items: [], sending: { k: 1, n: 1 } }).kind).toBe('sent');
  });
});

describe('sync card (home: quiet when everything is sent)', () => {
  it('everything sent and online: no card', () => {
    expect(syncCard(statusLine({ online: true, items: [item('stored')], sending: null }), true)).toBeNull();
  });
  it('everything sent but offline: the no-signal card', () => {
    expect(syncCard(statusLine({ online: false, items: [], sending: null }), false)).toBe(NO_SIGNAL_LINE);
  });
  it('waiting, sending and failed keep their card', () => {
    const waiting = statusLine({ online: false, items: [item('queued', 2)], sending: null });
    expect(syncCard(waiting, false)).toBe(waiting);
    const held = statusLine({ online: true, items: [item('held')], sending: null });
    expect(syncCard(held, true)?.kind).toBe('failed');
    expect(syncCard(statusLine({ online: true, items: [item('uploading')], sending: { k: 0, n: 1 } }), true)?.kind).toBe('sending');
  });
});
