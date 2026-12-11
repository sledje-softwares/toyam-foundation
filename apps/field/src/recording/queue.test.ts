import { describe, expect, it } from 'vitest';
import { ServerError } from '../outbox/server';
import { CropQueue } from './queue';
import { classifyCropError, cropErrorCode, cropServer, heldText, type CropServer } from './server';
import { MemoryCropStore } from './store';
import type { Crop } from './timeline';

const RID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const crop = (s: number, e: number): Crop => ({ start_ms: s, end_ms: e, name: null, checklist_item_id: null });

class FakeCropServer implements CropServer {
  calls: { recording_id: string; crops: Crop[]; client_crop_id: string }[] = [];
  errors: (ServerError | undefined)[] = [];
  onCall: () => void = () => {};
  async setCrops(req: { recording_id: string; crops: Crop[]; client_crop_id: string }) {
    this.calls.push(req);
    this.onCall();
    const e = this.errors.shift();
    if (e) throw e;
    return { crop_id: `crop-${this.calls.length}`, due_at: '2026-12-12T08:35:00Z', replayed: false };
  }
}

function setup(pending = false) {
  const store = new MemoryCropStore();
  const server = new FakeCropServer();
  const state = { pending, timers: [] as (() => void)[] };
  let n = 0;
  const q = new CropQueue({
    store, server, uuid: () => `client-${++n}`, partsPending: () => state.pending, random: () => 0.5,
    now: () => new Date('2026-12-10T08:35:00Z'),
    setTimer: (fn) => { state.timers.push(fn); return () => {}; },
  });
  return { q, store, server, state };
}
const add = (q: CropQueue, crops = [crop(0, 5_000)]) => q.add({ case_id: 'case-1', task_id: 'task-1', recording_id: RID, crops, total_ms: 60_000 });

describe('crop queue', () => {
  it('checks the list before keeping it', async () => {
    const { q } = setup();
    await q.init();
    expect(await add(q, [crop(0, 500)])).toEqual({ ok: false, error: 'Crop 1 is shorter than 1 second.' });
    expect(await add(q, [crop(50_000, 70_000)])).toMatchObject({ ok: false });
    expect(q.snapshot().saves).toHaveLength(0);
  });

  it('offline: kept on the phone; online: sent once with its client id, sorted, then read back and dropped', async () => {
    const { q, server, store } = setup();
    await q.init();
    const r = await add(q, [crop(10_000, 20_000), crop(0, 5_000)]);
    expect(r.ok).toBe(true);
    await q.whenIdle();
    expect(server.calls).toHaveLength(0);
    q.setOnline(true);
    await q.whenIdle();
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]!.crops.map((c) => c.start_ms)).toEqual([0, 10_000]);
    expect(server.calls[0]!.client_crop_id).toBe('client-1');
    expect(q.snapshot().saves[0]).toMatchObject({ state: 'sent', crop_id: 'crop-1', due_at: '2026-12-12T08:35:00Z' });
    await q.confirm(new Set(['client-1']));
    expect(q.snapshot().saves).toHaveLength(0);
    expect(store.rows.size).toBe(0);
  });

  it('a new save replaces the unsent one of the same recording', async () => {
    const { q, server } = setup();
    await q.init();
    await add(q, [crop(0, 5_000)]);
    await add(q, [crop(0, 9_000)]);
    expect(q.snapshot().saves).toHaveLength(1);
    q.setOnline(true);
    await q.whenIdle();
    expect(server.calls.map((c) => c.crops[0]!.end_ms)).toEqual([9_000]);
  });

  it('waits while parts are still on the phone, and goes once they are stored', async () => {
    const { q, server, state } = setup(true);
    await q.init();
    q.setOnline(true);
    expect((await add(q)).ok && q.snapshot().saves[0]!.state).toBe('waiting');
    await q.whenIdle();
    expect(server.calls).toHaveLength(0);
    state.pending = false;
    await q.partsChanged();
    await q.whenIdle();
    expect(server.calls).toHaveLength(1);
    expect(q.snapshot().saves[0]!.state).toBe('sent');
  });

  it('recording_incomplete waits while parts are on the phone, else is held with a clear line', async () => {
    const { q, server, state } = setup();
    await q.init();
    q.setOnline(true);
    // a part went back on the phone during the call (e.g. late-upload split): wait for it
    server.errors.push(new ServerError('rejected', 'recording_incomplete'));
    server.onCall = () => { state.pending = true; };
    await add(q);
    await q.whenIdle();
    expect(q.snapshot().saves[0]!.state).toBe('waiting');
    // parts stored, the server still misses one: for good
    server.onCall = () => {};
    server.errors.push(new ServerError('rejected', 'recording_incomplete'));
    state.pending = false;
    await q.partsChanged();
    await q.whenIdle();
    expect(server.calls).toHaveLength(2);
    expect(q.snapshot().saves[0]).toMatchObject({ state: 'held', held_text: 'Not saved: some parts of this recording did not reach the office.' });
  });

  it('task_closed / recording_final / crop rules are held for good; network errors back off and retry', async () => {
    const { q, server, state } = setup();
    await q.init();
    q.setOnline(true);
    server.errors.push(new ServerError('transient', 'network'));
    await add(q);
    await q.whenIdle();
    expect(q.snapshot().saves[0]!.state).toBe('queued');
    expect(q.snapshot().next_retry_at).not.toBeNull();
    server.errors.push(new ServerError('rejected', 'task_closed'));
    state.timers.shift()!();
    await q.whenIdle();
    expect(q.snapshot().saves[0]).toMatchObject({ state: 'held', held_text: heldText('task_closed', null) });
    expect(server.calls.map((c) => c.client_crop_id)).toEqual(['client-1', 'client-1']);
  });

  it('auth pauses; sendNow resumes; wipe clears and counts unsent', async () => {
    const { q, server } = setup();
    await q.init();
    q.setOnline(true);
    server.errors.push(new ServerError('auth', 'PGRST301'));
    await add(q);
    await q.whenIdle();
    expect(q.snapshot().paused).toBe(true);
    await q.sendNow();
    await q.whenIdle();
    expect(q.snapshot().saves[0]!.state).toBe('sent');
    await add(q, [crop(1_000, 3_000)]);
    expect(await q.wipe()).toBe(1);
    expect(q.snapshot().saves).toHaveLength(0);
  });

  it('a restart puts a save cut off mid-send back in the queue and forgets old sent ones', async () => {
    const store = new MemoryCropStore();
    const base = { case_id: 'c', task_id: 't', recording_id: RID, crops: [crop(0, 2_000)], attempts: 1, last_attempt_at: null, last_error: null, held_text: null, crop_id: null, due_at: null };
    await store.put({ ...base, client_crop_id: 'a', created_at: '2026-12-10T08:00:00Z', state: 'sending', sent_at: null });
    await store.put({ ...base, client_crop_id: 'b', created_at: '2026-11-01T08:00:00Z', state: 'sent', sent_at: '2026-11-01T08:00:00Z' });
    const q = new CropQueue({ store, server: new FakeCropServer(), uuid: () => 'x', partsPending: () => false, now: () => new Date('2026-12-10T09:00:00Z') });
    await q.init();
    expect(q.snapshot().saves.map((s) => [s.client_crop_id, s.state])).toEqual([['a', 'queued']]);
  });
});

describe('set_recording_crops errors', () => {
  it('reads the code from the hint, else from the message', () => {
    expect(cropErrorCode({ code: 'P0001', hint: 'task_closed', message: 'task_closed: The task is done' })).toBe('task_closed');
    expect(cropErrorCode({ code: 'P0001', hint: null, message: 'crops_overlap: Crop 2 overlaps' })).toBe('crops_overlap');
    expect(cropErrorCode({ code: '42501' })).toBeNull();
  });
  it('classifies wait / for good / transient / auth', () => {
    expect(classifyCropError({ code: 'P0001', hint: 'recording_incomplete' })).toMatchObject({ kind: 'rejected', code: 'recording_incomplete' });
    expect(classifyCropError({ code: 'P0001', hint: 'crop_too_long' })).toMatchObject({ kind: 'rejected', code: 'crop_too_long' });
    expect(classifyCropError({ code: 'P0001', hint: 'something_new' })).toMatchObject({ kind: 'rejected', code: 'something_new' });
    expect(classifyCropError({ code: '500', message: 'boom' })).toMatchObject({ kind: 'transient' });
    expect(classifyCropError({ code: 'PGRST301' })).toMatchObject({ kind: 'auth' });
  });
  it('turns server text into a line for the operator', () => {
    expect(heldText('crops_overlap', 'crops_overlap: Crop 2 overlaps the crop before it')).toBe('Not saved: Crop 2 overlaps the crop before it');
    expect(heldText('recording_final', null)).toMatch(/final/);
  });
  it('cropServer calls set_recording_crops and reads its answer', async () => {
    const calls: unknown[] = [];
    const s = cropServer({ rpc: async (fn, args) => { calls.push([fn, args]); return { data: { crop_id: 'k', due_at: null, replayed: true }, error: null }; } });
    expect(await s.setCrops({ recording_id: RID, crops: [crop(0, 1_000)], client_crop_id: 'c' })).toEqual({ crop_id: 'k', due_at: null, replayed: true });
    expect(calls[0]).toEqual(['set_recording_crops', { p_recording_id: RID, p_crops: [crop(0, 1_000)], p_client_crop_id: 'c' }]);
    const bad = cropServer({ rpc: async () => ({ data: null, error: { code: 'P0001', hint: 'case_closed', message: 'case_closed: closed' } }) });
    await expect(bad.setCrops({ recording_id: RID, crops: [], client_crop_id: 'c' })).rejects.toMatchObject({ code: 'case_closed' });
  });
});
