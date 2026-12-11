import { describe, expect, it } from 'vitest';
import type { RecordingView } from '../recording/group';
import type { PendingCrop } from '../recording/types';
import {
  canCrop, cropListLine, cropStatusLine, dayMonthTime, deleteRecordingConfirm, deleteRecordingIds, recordingMeta, recordingTitle, saveButton, savedSnack,
} from './recording';

const view = (over: Partial<RecordingView> = {}): RecordingView => ({
  id: 'r', case_id: 'c', task_id: 't', kind: 'audio', checklist_item_id: null,
  parts: [1, 2].map((n) => ({ part: n, duration_ms: 60_000, start_ms: (n - 1) * 60_000, evidence_id: `e${n}`, local: null, onPhone: false, hidden: false, file: null })),
  total_ms: 120_000, complete: true, sending: null, crops: null, cropSource: 'none', save: null, job_status: null, due_at: null, final: false, replaced: false, ...over,
});
const save = (state: PendingCrop['state'], over: Partial<PendingCrop> = {}): PendingCrop => ({
  client_crop_id: 'k', case_id: 'c', task_id: 't', recording_id: 'r', crops: [], created_at: '', state, attempts: 0, last_attempt_at: null,
  last_error: null, held_text: null, crop_id: null, due_at: null, sent_at: null, ...over,
});

describe('recording bubble text', () => {
  it('title and meta', () => {
    expect(recordingTitle(view())).toBe('Audio recording');
    expect(recordingTitle(view({ kind: 'video' }))).toBe('Video recording');
    expect(recordingMeta(view())).toBe('2:00 · 2 parts');
    expect(recordingMeta(view({ parts: view().parts.slice(0, 1), total_ms: 45_000 }))).toBe('0:45');
  });
  it('crop status line', () => {
    expect(cropStatusLine(view(), true)).toBeNull();
    expect(cropStatusLine(view({ cropSource: 'server', due_at: '2026-12-12T08:35:00Z' }), true)).toEqual({ text: 'Rest erased on 12/12 14:05', tone: 'info' });
    expect(cropStatusLine(view({ save: save('queued') }), false)?.tone).toBe('needs');
    expect(cropStatusLine(view({ save: save('sending') }), true)?.text).toBe('Saving crops…');
    expect(cropStatusLine(view({ save: save('waiting') }), true)?.text).toMatch(/all parts are sent/);
    expect(cropStatusLine(view({ save: save('held', { held_text: 'Not saved: the case is closed.' }) }), true)).toEqual({ text: 'Not saved: the case is closed.', tone: 'late' });
    expect(cropStatusLine(view({ job_status: 'running' }), true)?.text).toBe('Cutting the crops…');
    expect(dayMonthTime('bad')).toBe('');
  });
  it('Crop is offered only on an open task, before the crops are final, with every part known', () => {
    const open = new Set(['t']);
    expect(canCrop(view(), open)).toBe(true);
    expect(canCrop(view(), new Set())).toBe(false);
    expect(canCrop(view({ final: true }), open)).toBe(false);
    expect(canCrop(view({ complete: false }), open)).toBe(false);
  });
  it('Delete recording once every part is on the server', () => {
    expect(deleteRecordingIds(view())).toEqual(['e1', 'e2']);
    const pending = view();
    pending.parts[1] = { ...pending.parts[1]!, evidence_id: null, onPhone: true };
    expect(deleteRecordingIds(pending)).toBeNull();
    expect(deleteRecordingIds(view({ final: true }))).toBeNull();
    expect(deleteRecordingConfirm(view()).body).toMatch(/All 2 parts/);
  });
});

describe('crop screen text', () => {
  const c = (s: number, e: number) => ({ start_ms: s, end_ms: e, name: null, checklist_item_id: null });
  it('Save button', () => {
    expect(saveButton([], null, 60_000, null)).toEqual({ label: 'Save crops', enabled: false, problem: null });
    expect(saveButton([c(0, 500)], null, 60_000, null)).toMatchObject({ enabled: false, problem: 'Crop 1 is shorter than 1 second.' });
    expect(saveButton([c(0, 5_000)], [c(0, 5_000)], 60_000, null)).toEqual({ label: 'Saved', enabled: false, problem: null });
    expect(saveButton([c(0, 5_000), c(6_000, 9_000)], null, 60_000, null)).toEqual({ label: 'Save 2 crops', enabled: true, problem: null });
  });
  it('list line and snackbar', () => {
    expect(cropListLine([], 60_000)).toBe('No crops yet');
    expect(cropListLine([c(0, 5_000)], 60_000)).toBe('1 crop · 0:05 kept of 1:00');
    expect(savedSnack(true, false)).toBe('Crops saved');
    expect(savedSnack(false, false)).toMatch(/when online/);
    expect(savedSnack(true, true)).toMatch(/all parts/);
  });
});
