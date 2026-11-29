import { describe, expect, it } from 'vitest';
import type { OutboxItem } from '../outbox/types';
import { outboxRows, stuckReason } from './outboxRows';

const f = (id: string, sent: boolean) => ({ id, size_bytes: 1024, evidence_type: 'photo', original_filename: null, storage_path: sent ? 'p' : null });
const item = (o: Partial<OutboxItem>, files = [f('1', false)]) => ({
  client_message_id: 'm', case_id: 'c', state: 'queued', attempts: 0, last_error: null, files, ...o,
}) as unknown as OutboxItem;

describe('outbox rows', () => {
  it('sending k of n', () => {
    const [r] = outboxRows([item({ state: 'uploading' }, [f('1', true), f('2', false), f('3', false)])], true);
    expect(r?.stateText).toBe('Sending 2 of 3');
    expect(r?.state).toBe('sending');
  });
  it('stuck with reason after attempts', () => {
    const [r] = outboxRows([item({ attempts: 3, last_error: 'transient:network' })], true);
    expect(r?.state).toBe('stuck');
    expect(r?.detail).toMatch(/reach the server/);
    expect(r?.canRetry).toBe(true);
  });
  it('offline is stuck without retry', () => {
    const [r] = outboxRows([item({})], false);
    expect(r?.stateText).toBe('Waiting for internet');
    expect(r?.canRetry).toBe(false);
  });
  it('held shows office wording, no retry', () => {
    const [r] = outboxRows([item({ state: 'held', held_reason: 'upload_window_closed' })], true);
    expect(r?.state).toBe('held');
    expect(r?.canRetry).toBe(false);
  });
  it('sent items are not listed', () => expect(outboxRows([item({ state: 'stored' })], true)).toEqual([]));
  it('auth reason', () => expect(stuckReason('auth:expired', true)).toMatch(/sign-in/));
});
