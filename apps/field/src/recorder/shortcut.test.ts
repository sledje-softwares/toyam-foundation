// D91: which case the notification's Video / Audio record for, and saved parts → outbox.
import { beforeEach, describe, expect, it } from 'vitest';
import type { NewItem } from '../outbox/types';
import { drainParts, parsePart, pickTarget, type DrainDeps } from './shortcut';

const REC = '0f8fad5b-d9cb-469f-a165-70867728950e';
const label = (id: string) => ({ a: 'Asha', b: 'Bala' })[id] ?? '';
const task = (task_id: string, case_id: string, created_at = '2026-12-01') => ({ task_id, case_id, created_at });

describe('pickTarget', () => {
  it('takes the only case with an open task', () => {
    expect(pickTarget([task('t2', 'b')], null, label)).toEqual({ caseId: 'b', taskId: 't2', label: 'Bala' });
    expect(pickTarget([task('t1', 'a'), task('t3', 'a', '2026-12-05')], null, label)?.taskId).toBe('t3');
  });
  it('keeps the task of that case while it is open, else moves to its newest open task', () => {
    const cur = { caseId: 'a', taskId: 't1', label: 'Asha' };
    expect(pickTarget([task('t1', 'a', '2026-12-01'), task('t3', 'a', '2026-12-05')], cur, label)?.taskId).toBe('t1');
    expect(pickTarget([task('t1', 'a', '2026-12-01'), task('t3', 'a', '2026-12-05')], { ...cur, taskId: 'old' }, label)?.taskId).toBe('t3');
  });
  it('has no default once two cases are open, not even the case opened last', () => {
    const cur = { caseId: 'a', taskId: 't1', label: 'Asha' };
    expect(pickTarget([task('t1', 'a'), task('t2', 'b')], cur, label)).toBeNull();
    expect(pickTarget([task('t1', 'a'), task('t2', 'b')], null, label)).toBeNull();
  });
  it('has none without an open task', () => {
    expect(pickTarget([], { caseId: 'a', taskId: 't1', label: 'Asha' }, label)).toBeNull();
  });
  it('drops a target from another case when a different case is the only one open', () => {
    expect(pickTarget([task('t2', 'b')], { caseId: 'a', taskId: 't1', label: 'Asha' }, label)).toEqual({ caseId: 'b', taskId: 't2', label: 'Bala' });
  });
});

const note = (part: number, over: Record<string, unknown> = {}) => JSON.stringify({
  name: `${REC}-${part}`, sessionId: REC, index: part, uri: `file:///rec/${part}.mp4`, mediaType: 'video',
  startedAtMs: 1_000_000 + part * 60_000, durationMs: 60_000, width: 720, height: 1280, part, caseId: 'a', taskId: 't1', ...over,
});

describe('parsePart', () => {
  it('reads a note and refuses a broken one', () => {
    expect(parsePart(note(2))).toMatchObject({ part: 2, ctx: { caseId: 'a', taskId: 't1', categoryCode: null }, raw: { mediaType: 'video' } });
    expect(parsePart('{')).toBeNull();
    expect(parsePart(note(0))).toBeNull();
    expect(parsePart(note(1, { sessionId: 'x' }))).toBeNull();
    expect(parsePart(note(1, { taskId: undefined }))).toBeNull();
  });
});

describe('drainParts', () => {
  let items: NewItem[];
  let acked: string[];
  let removed: string[];
  let d: DrainDeps;
  beforeEach(() => {
    items = []; acked = []; removed = [];
    let n = 0;
    d = {
      list: async () => [note(2), note(1)],
      ack: async (x) => { acked.push(x); },
      exists: () => true,
      copy: async (_, name) => `file:///outbox/${name}`,
      fileSize: async () => 5000,
      sha256: async () => 'a'.repeat(64),
      remove: async (u) => { removed.push(u); },
      known: () => false,
      enqueue: async (i) => { items.push(i); },
      uuid: () => `u${++n}`,
      log: () => {},
    };
  });

  it('queues the parts in order as one recording, then acks', async () => {
    expect(await drainParts(d)).toBe(2);
    expect(items.map((i) => i.files![0]!.recording)).toEqual([
      { id: REC, part: 1, duration_ms: 60_000 }, { id: REC, part: 2, duration_ms: 60_000 },
    ]);
    expect(items[0]).toMatchObject({ case_id: 'a', task_id: 't1' });
    expect(acked).toEqual([`${REC}-1`, `${REC}-2`]);
  });
  it('does not queue a part twice', async () => {
    d.known = (_, p) => p === 1;
    expect(await drainParts(d)).toBe(1);
    expect(acked).toHaveLength(2);
  });
  it('keeps a part that could not be queued and goes on with the next', async () => {
    d.enqueue = async (i) => {
      if (i.files![0]!.recording!.part === 1) throw new Error('disk full');
      items.push(i);
    };
    expect(await drainParts(d)).toBe(1);
    expect(acked).toEqual([`${REC}-2`]);
    expect(removed).toEqual(['file:///outbox/1.mp4']);
  });
  it('drops an empty file and a note without a file', async () => {
    d.fileSize = async () => 0;
    d.exists = (u) => u.endsWith('1.mp4');
    expect(await drainParts(d)).toBe(0);
    expect(acked).toHaveLength(2);
  });
});
