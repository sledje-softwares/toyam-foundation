import { describe, expect, it } from 'vitest';
import { ServerError } from '../outbox/server';
import { DELETE_NOT_SENT_TEXT, DeleteQueue, DONE_KEEP_MS, pendingDeleteIds } from './queue';
import { classifyDeleteError, deleteServer, type DeleteReply, type DeleteServer } from './server';
import { MemoryDeleteStore } from './store';
import type { PendingDelete } from './types';

class FakeDeleteServer implements DeleteServer {
  /** Stored deletes by client_request_id (idempotent like delete_own_evidence). */
  stored = new Map<string, string>();
  calls: { evidence_id: string; client_request_id: string }[] = [];
  errors: (ServerError | undefined)[] = [];
  loseNextReply = false;
  async deleteFile(req: { evidence_id: string; client_request_id: string }): Promise<DeleteReply> {
    this.calls.push(req);
    if (this.stored.has(req.client_request_id)) return { evidence_id: req.evidence_id, deleted_at: '2026-12-08T09:15:00Z', replayed: true };
    const e = this.errors.shift();
    if (e) throw e;
    this.stored.set(req.client_request_id, req.evidence_id);
    if (this.loseNextReply) {
      this.loseNextReply = false;
      throw new ServerError('transient', 'network');
    }
    return { evidence_id: req.evidence_id, deleted_at: '2026-12-08T09:15:00Z', replayed: false };
  }
}

function setup(opts: { store?: MemoryDeleteStore } = {}) {
  const store = opts.store ?? new MemoryDeleteStore();
  const server = new FakeDeleteServer();
  let t = Date.parse('2026-12-08T09:00:00Z');
  let n = 0;
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const q = new DeleteQueue({
    store, server,
    uuid: () => 'dr-' + ++n,
    now: () => new Date(t),
    random: () => 0.5,
    setTimer: (fn, ms) => {
      const tm = { fn, ms, cancelled: false };
      timers.push(tm);
      return () => { tm.cancelled = true; };
    },
  });
  const fire = async () => {
    const tm = timers.filter((x) => !x.cancelled).pop();
    if (!tm) throw new Error('no timer');
    tm.cancelled = true;
    t += tm.ms;
    tm.fn();
    await q.whenIdle();
  };
  return { q, store, server, timers, fire };
}

const del = (q: DeleteQueue, evidence_id = 'e1', case_id = 'c1') => q.add({ case_id, evidence_id });

describe('DeleteQueue', () => {
  it('offline: kept on the phone and hides the file at once; sent with the same id when the network comes back', async () => {
    const { q, store, server } = setup();
    await q.init();
    expect((await del(q)).ok).toBe(true);
    await q.whenIdle();
    expect(server.calls).toHaveLength(0);
    expect(store.rows.size).toBe(1);
    expect(pendingDeleteIds(q.snapshot().deletes, 'c1')).toEqual(new Set(['e1']));
    expect(pendingDeleteIds(q.snapshot().deletes, 'other').size).toBe(0);
    q.setOnline(true);
    await q.whenIdle();
    expect(server.calls).toEqual([{ evidence_id: 'e1', client_request_id: 'dr-1' }]);
    const d = q.snapshot().deletes[0]!;
    expect([d.state, d.deleted_at]).toEqual(['done', '2026-12-08T09:15:00Z']);
    expect(pendingDeleteIds(q.snapshot().deletes).has('e1')).toBe(true); // still hidden until a fetch confirms
  });

  it('refuses files not on the server; a second Delete of the same file is the same request', async () => {
    const { q } = setup();
    await q.init();
    expect(await del(q, '')).toEqual({ ok: false, error: DELETE_NOT_SENT_TEXT });
    const a = await del(q);
    const b = await del(q);
    expect(a.ok && b.ok && a.entry.client_request_id === b.entry.client_request_id).toBe(true);
    expect(q.snapshot().deletes).toHaveLength(1);
  });

  it('transient errors back off and retry with the same client_request_id; a lost reply is stored once', async () => {
    const { q, server, timers, fire } = setup();
    await q.init();
    q.setOnline(true);
    server.errors.push(new ServerError('transient', 'http_503'));
    await del(q);
    await q.whenIdle();
    expect(q.snapshot().deletes[0]!.state).toBe('queued');
    expect(q.snapshot().next_retry_at).not.toBeNull();
    expect(timers.at(-1)!.ms).toBe(22_500);
    server.loseNextReply = true;
    await fire();
    expect(timers.at(-1)!.ms).toBe(45_000);
    await fire();
    expect(server.calls.map((c) => c.client_request_id)).toEqual(['dr-1', 'dr-1', 'dr-1']);
    expect(server.stored.size).toBe(1);
    expect(q.snapshot().deletes[0]!.state).toBe('done');
  });

  it('a refusal is kept as refused (file back in the thread) until acknowledged; the next delete still goes', async () => {
    const { q, server, store } = setup();
    await q.init();
    q.setOnline(true);
    server.errors.push(new ServerError('rejected', '55000'));
    await del(q, 'e1');
    await q.whenIdle();
    await del(q, 'e2');
    await q.whenIdle();
    const [a, b] = q.snapshot().deletes;
    expect([a!.state, a!.refused_code]).toEqual(['refused', '55000']);
    expect(b!.state).toBe('done');
    expect(pendingDeleteIds(q.snapshot().deletes)).toEqual(new Set(['e2']));
    await q.acknowledge(a!.client_request_id);
    expect(q.snapshot().deletes.map((d) => d.evidence_id)).toEqual(['e2']);
    expect(store.rows.size).toBe(1);
  });

  it('session refused pauses until a connectivity change', async () => {
    const { q, server } = setup();
    await q.init();
    q.setOnline(true);
    server.errors.push(new ServerError('auth', 'PGRST301'));
    await del(q, 'e1');
    await q.whenIdle();
    expect(q.snapshot().paused).toBe(true);
    await del(q, 'e2');
    await q.whenIdle();
    expect(server.calls).toHaveLength(1);
    q.setOnline(false);
    q.setOnline(true);
    await q.whenIdle();
    expect(q.snapshot().deletes.map((d) => d.state)).toEqual(['done', 'done']);
  });

  it('restart: cut off mid-send goes back to queued; old done entries are dropped; confirm and wipe', async () => {
    const store = new MemoryDeleteStore();
    const base: PendingDelete = {
      client_request_id: 'x', case_id: 'c1', evidence_id: 'e1', created_at: '2026-12-08T08:00:00Z', state: 'sending', attempts: 1,
      last_attempt_at: null, last_error: null, refused_code: null, deleted_at: null, done_at: null,
    };
    await store.put(base);
    await store.put({ ...base, client_request_id: 'old', evidence_id: 'e2', state: 'done', done_at: new Date(Date.parse('2026-12-08T09:00:00Z') - DONE_KEEP_MS - 1).toISOString() });
    await store.put({ ...base, client_request_id: 'recent', evidence_id: 'e3', state: 'done', done_at: '2026-12-08T08:30:00Z' });
    const { q } = setup({ store });
    await q.init();
    expect(q.snapshot().deletes.map((d) => [d.client_request_id, d.state])).toEqual([['x', 'queued'], ['recent', 'done']]);
    expect(store.rows.has('old')).toBe(false);
    await q.confirm(new Set(['e3', 'e1'])); // only done entries go
    expect(q.snapshot().deletes.map((d) => d.client_request_id)).toEqual(['x']);
    expect(await q.wipe()).toBe(1);
    expect(store.rows.size).toBe(0);
  });
});

describe('deleteServer / classifyDeleteError', () => {
  it('calls delete_own_evidence with the client request id', async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const s = deleteServer({ rpc: async (fn, args) => { calls.push([fn, args]); return { data: { evidence_id: 'e1', deleted_at: 't', replayed: true }, error: null }; } });
    expect(await s.deleteFile({ evidence_id: 'e1', client_request_id: 'r1' })).toEqual({ evidence_id: 'e1', deleted_at: 't', replayed: true });
    expect(calls).toEqual([['delete_own_evidence', { p_evidence_id: 'e1', p_client_request_id: 'r1' }]]);
  });
  it('permanent refusals, session and network errors', async () => {
    const fail = (error: { code?: string; hint?: string; message?: string }, status?: number) =>
      deleteServer({ rpc: async () => ({ data: null, error, status }) }).deleteFile({ evidence_id: 'e', client_request_id: 'r' });
    for (const code of ['P0002', '55000', '42501', '22023', 'PGRST202']) {
      await expect(fail({ code })).rejects.toMatchObject({ kind: 'rejected', code });
    }
    await expect(fail({ code: 'PGRST301' })).rejects.toMatchObject({ kind: 'auth' });
    await expect(fail({ code: '' }, 503)).rejects.toMatchObject({ kind: 'transient' });
    const thrown = deleteServer({ rpc: async () => { throw new Error('Network request failed'); } });
    await expect(thrown.deleteFile({ evidence_id: 'e', client_request_id: 'r' })).rejects.toMatchObject({ kind: 'transient', code: 'network' });
    expect(classifyDeleteError({ code: '42501', hint: 'upload_window_closed' }).kind).toBe('rejected');
  });
});
