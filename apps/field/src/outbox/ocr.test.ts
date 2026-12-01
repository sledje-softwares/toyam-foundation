// Device OCR in the outbox (gap 35, D73): read from the original after the copies are made (the original
// stays on the phone until it is read), sent after the original and its copies, never in
// post_thread_message, idempotent retries, silent drops, drain, restart, split.
import { describe, expect, it } from 'vitest';
import { FakeOcrServer, fakeMakeCopies, fakeOcr, item, newFile, setup } from './fakes.test-helpers';
import { ServerError } from './server';
import { MemoryStore } from './store';
import { MAX_COPY_ATTEMPTS, type OutboxFile, type OutboxItem, type OutboxOcr } from './types';

const photo = () => newFile();
const video = () => newFile({ mime_type: 'video/mp4', ext: 'mp4', evidence_type: 'video' });

function rig(opts: { read?: (f: OutboxFile, it: OutboxItem) => Promise<OutboxOcr | null>; store?: MemoryStore } = {}) {
  const server = new FakeOcrServer();
  const made: string[] = [];
  const reads: { path: string | undefined; category: string | null }[] = [];
  const read = opts.read ?? (async (f: OutboxFile, it: OutboxItem) => {
    reads.push({ path: f.local_path, category: it.category_code });
    return fakeOcr();
  });
  const s = setup({ server, makeCopies: fakeMakeCopies(made), readOcr: read, ...(opts.store ? { store: opts.store } : {}) });
  const order: string[] = [];
  const post = server.postMessage.bind(server);
  server.postMessage = async (m) => {
    order.push('post');
    return post(m);
  };
  const record = server.recordDerivative.bind(server);
  server.recordDerivative = async (r) => {
    order.push(`record w${r.width}`);
    return record(r);
  };
  const ocr = server.recordOcr.bind(server);
  server.recordOcr = async (r) => {
    order.push('ocr');
    return ocr(r);
  };
  return { ...s, server, made, reads, order };
}

describe('device OCR: making and sending', () => {
  it('reads the original and records the text (source_width = its long edge) after the original and both copies', async () => {
    const r = rig();
    await r.outbox.init();
    r.outbox.setOnline(true);
    const f = photo();
    await r.outbox.enqueue(item([f], { category_code: 'rc' }));
    await r.outbox.whenIdle();
    expect(r.reads).toHaveLength(1);
    expect(r.reads[0]!.path).toBe(f.local_path);
    expect(r.reads[0]!.category).toBe('rc');
    expect(r.order).toEqual(['post', 'record w1024', 'record w512', 'ocr']);
    expect(r.server.ocrs[0]).toMatchObject({ case_id: 'case-1', original_sha256: f.sha256, source_width: 2048, text: 'MH 12 AB 3456' });
    expect(r.removed).toContain(f.local_path); // deleted once read and stored
  });

  it('never sends OCR inside post_thread_message', async () => {
    const r = rig();
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([photo()]));
    await r.outbox.whenIdle();
    for (const m of r.server.postCalls) for (const i of m.items) expect(i).not.toHaveProperty('ocr');
  });

  it('neither the message nor the copies wait for OCR; the original is kept until it is read', async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const r = rig({ read: async () => (await gate, fakeOcr()) });
    await r.outbox.init();
    r.outbox.setOnline(true);
    const f = photo();
    await r.outbox.enqueue(item([f]));
    await r.outbox.run();
    expect(r.order).toEqual(['post', 'record w1024', 'record w512']); // stored ✓ and copies sent while OCR runs
    expect(r.removed).not.toContain(f.local_path); // the read still needs it
    expect(r.outbox.snapshot().items).toHaveLength(1); // kept (invisible) until the text is sent
    release();
    await r.outbox.whenIdle();
    expect(r.order).toEqual(['post', 'record w1024', 'record w512', 'ocr']);
    expect(r.removed).toContain(f.local_path);
    expect(r.outbox.snapshot().items).toHaveLength(0); // pruned once everything is sent
  });

  it('read before the message is stored: the send deletes the original as usual', async () => {
    const r = rig();
    await r.outbox.init();
    const f = photo();
    await r.outbox.enqueue(item([f]));
    await r.outbox.whenIdle(); // offline: copies made and the photo read, nothing sent
    expect(r.reads).toHaveLength(1);
    expect(r.removed).not.toContain(f.local_path);
    r.outbox.setOnline(true);
    await r.outbox.whenIdle();
    expect(r.removed.filter((p) => p === f.local_path)).toHaveLength(1);
    expect(r.server.ocrs).toHaveLength(1);
  });

  it('without device OCR the original is deleted when the message is stored', async () => {
    const server = new FakeOcrServer();
    const s = setup({ server, makeCopies: fakeMakeCopies() });
    await s.outbox.init();
    s.outbox.setOnline(true);
    const f = photo();
    await s.outbox.enqueue(item([f]));
    await s.outbox.run();
    expect(s.removed).toContain(f.local_path);
    expect(server.ocrs).toHaveLength(0);
  });

  it('videos and documents are not read; a failed read sends nothing and blocks nothing', async () => {
    const r = rig({ read: async () => { throw new Error('ML Kit failed'); } });
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([video(), photo()]));
    await r.outbox.whenIdle();
    expect(r.server.ocrs).toHaveLength(0);
    expect(r.server.recorded).toHaveLength(2);
    expect(r.outbox.snapshot().items).toHaveLength(0);
  });

  it('a photo whose copies could not be made (e.g. low storage) is still read from its original', async () => {
    const server = new FakeOcrServer();
    let reads = 0;
    const s = setup({ server, makeCopies: async () => [], readOcr: async () => (reads++, fakeOcr()) });
    await s.outbox.init();
    s.outbox.setOnline(true);
    await s.outbox.enqueue(item([photo()]));
    await s.outbox.whenIdle();
    expect(reads).toBe(1);
    expect(server.ocrs).toHaveLength(1);
  });

  it('a photo is not read before its copies are made (no copy step = no device OCR)', async () => {
    const server = new FakeOcrServer();
    let reads = 0;
    const s = setup({ server, readOcr: async () => (reads++, fakeOcr()) });
    await s.outbox.init();
    s.outbox.setOnline(true);
    const f = photo();
    await s.outbox.enqueue(item([f]));
    await s.outbox.whenIdle();
    expect(reads).toBe(0);
    expect(s.removed).toContain(f.local_path);
  });

  it('read offline, sent when back online', async () => {
    const r = rig();
    await r.outbox.init();
    await r.outbox.enqueue(item([photo()]));
    await r.outbox.whenIdle();
    expect(r.reads).toHaveLength(1);
    expect(r.server.ocrs).toHaveLength(0);
    r.outbox.setOnline(true);
    await r.outbox.whenIdle();
    expect(r.server.ocrs).toHaveLength(1);
  });
});

describe('device OCR: errors', () => {
  it('a refusal drops the OCR silently (the file stays sent)', async () => {
    const r = rig();
    r.server.ocrErrors.push(new ServerError('rejected', '42501'));
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([photo()]));
    await r.outbox.whenIdle();
    expect(r.server.ocrs).toHaveLength(0);
    expect(r.outbox.snapshot().items).toHaveLength(0);
    expect(r.outbox.snapshot().next_retry_at).toBeNull();
  });

  it('transient errors back off and retry with the same payload; dropped after MAX_COPY_ATTEMPTS', async () => {
    const r = rig();
    r.server.ocrErrors.push(new ServerError('transient', 'network'));
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([photo()]));
    await r.outbox.whenIdle();
    expect(r.server.ocrs).toHaveLength(0);
    expect(r.outbox.snapshot().next_retry_at).not.toBeNull();
    expect(r.outbox.snapshot().items).toHaveLength(1); // kept (invisible) until the text is sent
    r.clock.advance(60 * 60 * 1000);
    await r.outbox.run();
    await r.outbox.whenIdle();
    expect(r.server.ocrs).toHaveLength(1);

    const w = rig();
    for (let i = 0; i < MAX_COPY_ATTEMPTS; i++) w.server.ocrErrors.push(new ServerError('transient', 'network'));
    await w.outbox.init();
    w.outbox.setOnline(true);
    await w.outbox.enqueue(item([photo()]));
    for (let i = 0; i < MAX_COPY_ATTEMPTS + 1; i++) {
      w.clock.advance(60 * 60 * 1000);
      await w.outbox.run();
      await w.outbox.whenIdle();
    }
    expect(w.server.ocrs).toHaveLength(0);
    expect(w.outbox.snapshot().items).toHaveLength(0);
  });

  it('an expired session pauses like for files', async () => {
    const r = rig();
    r.server.ocrErrors.push(new ServerError('auth', 'PGRST301'));
    const events: string[] = [];
    r.outbox.onEvent((e) => events.push(e.type));
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([photo()]));
    await r.outbox.whenIdle();
    expect(r.outbox.snapshot().paused).toBe(true);
    expect(events).toContain('auth_blocked');
  });
});

describe('device OCR: restart, drain, split, removal', () => {
  it('after a restart a stored photo not read yet is read then from its kept original', async () => {
    const store = new MemoryStore();
    const first = rig({ store, read: () => new Promise(() => {}) }); // app killed while reading
    await first.outbox.init();
    first.outbox.setOnline(true);
    const f = photo();
    await first.outbox.enqueue(item([f]));
    await first.outbox.run();
    const saved = (await store.load())[0]!;
    expect(saved.state).toBe('stored');
    expect(saved.files[0]!.copies).toEqual([]); // sent
    expect(saved.files[0]!.ocr).toBeUndefined();
    expect(first.removed).not.toContain(f.local_path); // kept for the read

    const again = rig({ store });
    await again.outbox.init();
    again.outbox.setOnline(true);
    await again.outbox.whenIdle();
    expect(again.reads).toEqual([{ path: f.local_path, category: null }]);
    expect(again.server.ocrs).toHaveLength(1);
    expect(again.removed).toContain(f.local_path);
    expect(again.outbox.snapshot().items).toHaveLength(0);
  });

  it('a recorded result is persisted, so a restart does not read again', async () => {
    const store = new MemoryStore();
    const first = rig({ store });
    await first.outbox.init();
    await first.outbox.enqueue(item([photo()]));
    await first.outbox.whenIdle();
    expect((await store.load())[0]!.files[0]!.ocr).toMatchObject({ text: 'MH 12 AB 3456' });
    const again = rig({ store });
    await again.outbox.init();
    again.outbox.setOnline(true);
    await again.outbox.whenIdle();
    expect(again.reads).toHaveLength(0);
    expect(again.server.ocrs).toHaveLength(1);
  });

  it('drain mode (remote sign-out) neither reads nor sends OCR', async () => {
    const r = rig();
    await r.outbox.init();
    r.outbox.useServer(r.server, 'drain');
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([photo()]));
    await r.outbox.whenIdle();
    expect(r.reads).toHaveLength(0);
    expect(r.server.ocrs).toHaveLength(0);
  });

  it('the result finds its file after a late-upload split', async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const r = rig({ read: async () => (await gate, fakeOcr()) });
    const a = photo();
    const b = photo();
    r.server.refuseSha.add(b.sha256);
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([a, b]));
    await r.outbox.run();
    release();
    await r.outbox.whenIdle();
    expect(r.server.ocrs.map((o) => o.original_sha256)).toEqual([a.sha256]); // b is held: not stored, no OCR sent
  });

  it('a removed file is not read and its result is discarded', async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const r = rig({ read: async () => (await gate, fakeOcr()) });
    await r.outbox.init();
    const it0 = await r.outbox.enqueue(item([photo(), photo()]));
    await new Promise((res) => setTimeout(res, 0));
    await r.outbox.removeFile(it0.client_message_id, it0.files[0]!.id);
    release();
    await r.outbox.whenIdle();
    const left = r.outbox.snapshot().items[0]!;
    expect(left.files).toHaveLength(1);
    expect(left.files[0]!.ocr).toMatchObject({ text: 'MH 12 AB 3456' });
  });

  it('wipe discards pending OCR', async () => {
    const r = rig();
    await r.outbox.init();
    await r.outbox.enqueue(item([photo()]));
    await r.outbox.whenIdle();
    await r.outbox.wipe();
    r.outbox.setOnline(true);
    await r.outbox.whenIdle();
    expect(r.server.ocrs).toHaveLength(0);
  });
});
