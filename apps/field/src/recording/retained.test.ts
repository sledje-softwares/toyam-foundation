import { describe, expect, it } from 'vitest';
import { LOW_STORAGE_WARN_BYTES } from '../outbox/selectors';
import type { OutboxFile } from '../outbox/types';
import { partKey, releaseDecision, RETAIN_AFTER_TASK_MS, RetainedRecordings, type RetainedIo, type RetainedPart } from './retained';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const RID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function fakeIo(free = 4 * GB) {
  const files = new Set<string>();
  let saved: RetainedPart[] = [];
  const io: RetainedIo & { free: number; failMove: boolean } = {
    free, failMove: false,
    async move(from, name) {
      if (this.failMove) throw new Error('no');
      files.delete(from);
      const to = `file:///docs/recordings/${name}`;
      files.add(to);
      return to;
    },
    async remove(uri) { files.delete(uri); },
    async freeBytes() { return this.free; },
    async load() { return saved.map((p) => ({ ...p })); },
    async save(parts) { saved = parts.map((p) => ({ ...p })); },
  };
  return { io, files, saved: () => saved };
}

const file = (part: number, over: Partial<OutboxFile> = {}): OutboxFile => ({
  id: `f${part}`, local_path: `file:///docs/outbox/p${part}.m4a`, sha256: String(part).padStart(64, 'a'), size_bytes: 1 * MB,
  mime_type: 'audio/mp4', ext: 'm4a', evidence_type: 'audio', device_captured_at: '', gps: null, capture_source: 'camera',
  original_filename: null, checklist_item_id: null, storage_path: 'x', bytes_sent: 0, recording: { id: RID, part, duration_ms: 60_000 }, ...over,
});
const ITEM = { case_id: 'case-1', task_id: 'task-1' };

describe('retained recordings', () => {
  it('takes a stored part over (moved into its folder) and survives a restart', async () => {
    const { io, files } = fakeIo();
    const r = new RetainedRecordings(io, () => new Date('2026-12-10T08:00:00Z'));
    await r.init();
    expect(await r.retain(ITEM, file(1))).toBe(true);
    expect(r.paths().get(partKey(RID, 1))).toBe(`file:///docs/recordings/${RID}-p1.m4a`);
    expect(files.has(`file:///docs/recordings/${RID}-p1.m4a`)).toBe(true);
    const again = new RetainedRecordings(io);
    await again.init();
    expect(again.list()).toHaveLength(1);
  });

  it('says no for a file that is not a part, when space is low, or when the move fails', async () => {
    const { io } = fakeIo(LOW_STORAGE_WARN_BYTES - 1);
    const r = new RetainedRecordings(io);
    await r.init();
    expect(await r.retain(ITEM, file(1))).toBe(false);
    io.free = 4 * GB;
    expect(await r.retain(ITEM, file(1, { recording: undefined }))).toBe(false);
    io.failMove = true;
    expect(await r.retain(ITEM, file(2))).toBe(false);
    expect(r.list()).toHaveLength(0);
  });

  it('starts the 72 h clock when the task is no longer open, stops it when it is open again, releases after', async () => {
    const { io, files } = fakeIo();
    let now = new Date('2026-12-10T08:00:00Z');
    const r = new RetainedRecordings(io, () => now);
    await r.init();
    await r.retain(ITEM, file(1));
    await r.retain(ITEM, file(2));
    await r.noteOpenTasks(new Set(['task-1']));
    expect(r.list().every((p) => p.task_gone_at === null)).toBe(true);
    await r.noteOpenTasks(new Set());
    expect(r.list()[0]!.task_gone_at).toBe('2026-12-10T08:00:00.000Z');
    now = new Date(now.getTime() + RETAIN_AFTER_TASK_MS - 1);
    await r.noteOpenTasks(new Set());
    expect(r.list()).toHaveLength(2);
    now = new Date(now.getTime() + 1);
    await r.sweep(null);
    expect(r.list()).toHaveLength(0);
    expect(files.size).toBe(0);
  });

  it('releases a final recording at once, and wipes everything at sign-out', async () => {
    const { io } = fakeIo();
    const r = new RetainedRecordings(io);
    await r.init();
    await r.retain(ITEM, file(1));
    await r.retain(ITEM, file(1, { recording: { id: 'other', part: 1, duration_ms: 5 } }));
    await r.sweep(null, new Set([RID]));
    expect(r.list().map((p) => p.recording_id)).toEqual(['other']);
    await r.wipe();
    expect(r.list()).toHaveLength(0);
  });
});

describe('releaseDecision (low storage)', () => {
  const p = (rid: string, at: string, size: number): RetainedPart => ({
    recording_id: rid, part: 1, case_id: 'c', task_id: 't', local_path: `file:///r/${rid}`, duration_ms: 1, size_bytes: size,
    mime_type: 'audio/mp4', sha256: 'x', retained_at: at, task_gone_at: null,
  });
  const now = new Date('2026-12-10T08:00:00Z');
  it('nothing goes while space is fine', () => {
    expect(releaseDecision([p('a', '1', 100 * MB)], { now, freeBytes: 4 * GB })).toEqual([]);
    expect(releaseDecision([p('a', '1', 100 * MB)], { now, freeBytes: null })).toEqual([]);
  });
  it('oldest recordings go first until free space is back above the warn line', () => {
    const parts = [p('new', '2026-12-10T07:00:00Z', 200 * MB), p('old', '2026-12-09T07:00:00Z', 200 * MB), p('mid', '2026-12-09T09:00:00Z', 200 * MB)];
    expect(releaseDecision(parts, { now, freeBytes: LOW_STORAGE_WARN_BYTES - 150 * MB })).toEqual(['old']);
    expect(releaseDecision(parts, { now, freeBytes: LOW_STORAGE_WARN_BYTES - 300 * MB })).toEqual(['old', 'mid']);
  });
});
