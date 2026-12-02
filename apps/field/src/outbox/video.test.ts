// D74 videos in the outbox: compressed before upload, order original → message → frame → record, `media` in p_items,
// progress, refusals set aside with their reason, retries, restarts, removal while compressing.
import { describe, expect, it } from 'vitest';
import type { VideoResult } from '../capture/video';
import { MAX_VIDEO_ATTEMPTS, VIDEO_TEXT, VideoPrepError } from '../capture/video';
import { FakeDerivServer, item, newFile, setup } from './fakes.test-helpers';
import { MemoryStore } from './store';
import type { MediaInfo, OutboxCopy, OutboxFile } from './types';

const ORIGINAL_SHA = 'c'.repeat(64);
const UPLOAD_SHA = 'd'.repeat(64);
const video = () => newFile({
  local_path: 'file:///data/outbox/picked.mp4', sha256: ORIGINAL_SHA, size_bytes: 125_000_000, mime_type: 'video/quicktime', ext: 'mov',
  evidence_type: 'video', gps: null, capture_source: 'gallery', original_filename: 'VID_1.mov',
});
const media = (over: Partial<MediaInfo> = {}): MediaInfo => ({
  duration_ms: 61_000, width: 1280, height: 720, recorded_at: '2026-11-30T10:15:30.000Z', original_sha256: ORIGINAL_SHA,
  original_size_bytes: 125_000_000, original_mime: 'video/quicktime', transcoded: true, ...over,
});
const frameOf = (f: OutboxFile): OutboxCopy => ({
  width: 512, local_path: `file:///data/outbox/copy-${f.id}-w512.jpg`, sha256: 'f'.repeat(64), size_bytes: 40_000,
  pixel_width: 512, pixel_height: 288, storage_path: null, attempts: 0,
});
const ready = (f: OutboxFile, over: Partial<Extract<VideoResult, { kind: 'ready' }>> = {}): VideoResult => ({
  kind: 'ready', transcoded: true,
  upload: { local_path: `file:///data/outbox/video-${f.id}.mp4`, sha256: UPLOAD_SHA, size_bytes: 20_000_000, mime_type: 'video/mp4', ext: 'mp4' },
  media: media(), frame: frameOf(f), ...over,
});

/** A controllable prepareVideo: each call waits until the test answers it. */
function manualPrep() {
  const calls: { f: OutboxFile; attempt: number; progress: (p: number) => void; answer: (r: VideoResult) => void; fail: (e: unknown) => void }[] = [];
  const fn = (f: OutboxFile, attempt: number, progress: (p: number) => void) =>
    new Promise<VideoResult>((answer, fail) => calls.push({ f, attempt, progress, answer, fail }));
  return { fn, calls };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  if (!cond()) throw new Error('condition not met');
}

function rig(prepareVideo?: (f: OutboxFile, attempt: number, p: (x: number) => void) => Promise<VideoResult>, store?: MemoryStore) {
  const server = new FakeDerivServer();
  const order: string[] = [];
  const s = setup({ server, store, prepareVideo });
  const post = server.postMessage.bind(server);
  server.postMessage = async (m) => {
    order.push(`post ${m.items.map((i) => i.evidence_type).join(',')}`);
    return post(m);
  };
  const put = s.transport.put.bind(s.transport);
  s.transport.put = async (url, h, p, cb) => {
    order.push(url.includes('/derived/') ? `put frame w${/\/w(\d+)-/.exec(url)![1]}` : `put ${p}`);
    return put(url, h, p, cb);
  };
  const record = server.recordDerivative.bind(server);
  server.recordDerivative = async (r) => {
    order.push(`record w${r.width} of ${r.original_sha256.slice(0, 1)}`);
    return record(r);
  };
  return { ...s, server, order };
}

describe('videos in the outbox (D74)', () => {
  it('compresses before upload, then: video PUT → message (with media) → frame PUT → record; picked file deleted', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    const it0 = await r.outbox.enqueue(item([video()]));
    await until(() => prep.calls.length === 1);
    expect(r.order).toEqual([]); // nothing goes while it compresses
    const f = prep.calls[0]!.f;
    expect(f.video).toEqual({ stage: 'pending', media: null, frame: false, attempts: 0, problem: null });

    prep.calls[0]!.progress(0.45);
    expect(r.outbox.snapshot().compressing).toEqual({ [f.id]: 0.45 });

    prep.calls[0]!.answer(ready(f));
    await r.outbox.whenIdle();
    expect(r.outbox.snapshot().compressing).toEqual({});
    expect(r.order).toEqual([
      `put file:///data/outbox/video-${f.id}.mp4`,
      'post video',
      'put frame w512',
      'record w512 of d', // the frame belongs to the uploaded file (its hash)
    ]);
    const posted = r.server.postCalls[0]!.items[0]!;
    expect(posted).toMatchObject({ evidence_type: 'video', sha256: UPLOAD_SHA, size_bytes: 20_000_000, mime_type: 'video/mp4', media: media() });
    expect(r.server.presignCalls[0]).toMatchObject({ sha256: UPLOAD_SHA, ext: 'mp4', mime_type: 'video/mp4', size_bytes: 20_000_000 });
    expect(r.server.derivPresigns[0]).toMatchObject({ original_sha256: UPLOAD_SHA, copies: [{ width: 512 }] });
    expect(r.removed).toContain('file:///data/outbox/picked.mp4');
    expect(r.removed).toContain(`file:///data/outbox/video-${f.id}.mp4`);
    expect(r.removed).toContain(`file:///data/outbox/copy-${f.id}-w512.jpg`);
    expect(r.outbox.snapshot().items.find((i) => i.client_message_id === it0.client_message_id)).toBeUndefined(); // pruned
  });

  it('a kept video keeps its file; media only on videos; photos never wait for a compressing video', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([video()]));
    await r.outbox.enqueue(item([newFile()]));
    await until(() => r.server.postCalls.length === 1);
    expect(r.server.postCalls[0]!.items[0]).not.toHaveProperty('media'); // the photo went first
    const f = prep.calls[0]!.f;
    prep.calls[0]!.answer(ready(f, { transcoded: false, upload: { local_path: f.local_path, sha256: ORIGINAL_SHA, size_bytes: f.size_bytes, mime_type: f.mime_type, ext: f.ext }, media: media({ transcoded: false }) }));
    await r.outbox.whenIdle();
    const v = r.server.postCalls[1]!.items[0]!;
    expect(v).toMatchObject({ sha256: ORIGINAL_SHA, mime_type: 'video/quicktime', media: { transcoded: false, original_sha256: ORIGINAL_SHA } });
  });

  it('without a frame or media the video still goes (no media key, no derivative call)', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([video()]));
    await until(() => prep.calls.length === 1);
    prep.calls[0]!.answer(ready(prep.calls[0]!.f, { frame: null, media: null }));
    await r.outbox.whenIdle();
    expect(r.server.postCalls[0]!.items[0]).not.toHaveProperty('media');
    expect(r.server.derivPresigns).toEqual([]);
  });

  it('a refused video waits on the phone with its reason; the rest of its message goes alone', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([newFile(), video()], { caption: 'garage' }));
    await until(() => prep.calls.length === 1);
    prep.calls[0]!.answer({ kind: 'refused', message: 'too long' });
    await r.outbox.whenIdle();
    expect(r.server.postCalls).toHaveLength(1);
    expect(r.server.postCalls[0]).toMatchObject({ body: 'garage', items: [{ evidence_type: 'photo' }] });
    const held = r.outbox.snapshot().items.find((i) => i.state === 'held')!;
    expect(held).toMatchObject({ held_reason: 'video', caption: null, files: [{ evidence_type: 'video', video: { problem: 'too long' } }] });
    // "Send now" does not compress it again or send it
    await r.outbox.sendNow();
    await r.outbox.whenIdle();
    expect(prep.calls).toHaveLength(1);
    expect(r.outbox.snapshot().items.find((i) => i.client_message_id === held.client_message_id)?.state).toBe('held');
    // the operator removes it
    expect(await r.outbox.removeFile(held.client_message_id, held.files[0]!.id)).toBe(true);
    expect(r.outbox.snapshot().items.some((i) => i.state === 'held')).toBe(false);
  });

  it('a lone refused video holds its own message', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    const it0 = await r.outbox.enqueue(item([video()]));
    await until(() => prep.calls.length === 1);
    prep.calls[0]!.answer({ kind: 'refused', message: 'too long' });
    await r.outbox.whenIdle();
    expect(r.outbox.snapshot().items[0]).toMatchObject({ client_message_id: it0.client_message_id, state: 'held', held_reason: 'video' });
    expect(r.server.postCalls).toEqual([]);
  });

  it('failures are tried again later with the attempt count; after the last one the video is set aside', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([video()]));
    for (let n = 0; n < MAX_VIDEO_ATTEMPTS; n++) {
      await until(() => prep.calls.length === n + 1);
      expect(prep.calls[n]!.attempt).toBe(n);
      prep.calls[n]!.fail(new Error('codec'));
      await r.outbox.whenIdle();
      if (n < MAX_VIDEO_ATTEMPTS - 1) {
        expect(r.timers.length).toBeGreaterThan(0);
        r.timers.splice(0).forEach((t) => t.fn()); // the retry timer fires
      }
    }
    expect(r.outbox.snapshot().items[0]).toMatchObject({ state: 'held', held_reason: 'video', files: [{ video: { problem: VIDEO_TEXT.unusable } }] });
  });

  it('waiting for space does not use up attempts', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([video()]));
    await until(() => prep.calls.length === 1);
    prep.calls[0]!.fail(new VideoPrepError('no_space'));
    await r.outbox.whenIdle();
    expect(r.outbox.snapshot().items[0]!.files[0]!.video).toMatchObject({ stage: 'pending', attempts: 0 });
    expect(r.timers.some((t) => t.ms === 5 * 60_000)).toBe(true);
  });

  it('after a restart mid-compression it starts again from the picked file; nothing half-made is sent', async () => {
    const store = new MemoryStore();
    const first = manualPrep();
    const a = rig(first.fn, store);
    await a.outbox.init();
    await a.outbox.enqueue(item([video()]));
    await until(() => first.calls.length === 1); // the app is killed here (the call never answers)

    const second = manualPrep();
    const b = rig(second.fn, store);
    await b.outbox.init();
    b.outbox.setOnline(true);
    await until(() => second.calls.length === 1);
    expect(second.calls[0]!.f).toMatchObject({ local_path: 'file:///data/outbox/picked.mp4', sha256: ORIGINAL_SHA, video: { stage: 'pending' } });
    expect(b.server.presignCalls).toEqual([]);
    second.calls[0]!.answer(ready(second.calls[0]!.f));
    await b.outbox.whenIdle();
    expect(b.server.postCalls[0]!.items[0]).toMatchObject({ sha256: UPLOAD_SHA, media: media() });
  });

  it('removed while compressing: the result is dropped and its files deleted', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    const it0 = await r.outbox.enqueue(item([video()]));
    await until(() => prep.calls.length === 1);
    const f = prep.calls[0]!.f;
    await r.outbox.removeFile(it0.client_message_id, f.id);
    prep.calls[0]!.answer(ready(f));
    await r.outbox.whenIdle();
    expect(r.removed).toEqual(expect.arrayContaining(['file:///data/outbox/picked.mp4', `file:///data/outbox/video-${f.id}.mp4`, `file:///data/outbox/copy-${f.id}-w512.jpg`]));
    expect(r.server.postCalls).toEqual([]);
  });

  it('without the media module videos go as picked (no stage, no media)', async () => {
    const r = rig(undefined);
    await r.outbox.init();
    r.outbox.setOnline(true);
    await r.outbox.enqueue(item([video()]));
    await r.outbox.whenIdle();
    expect(r.server.postCalls[0]!.items[0]).toMatchObject({ sha256: ORIGINAL_SHA, mime_type: 'video/quicktime' });
    expect(r.server.postCalls[0]!.items[0]).not.toHaveProperty('media');
  });

  it('a media refusal from the server (22023) holds the message instead of retrying forever', async () => {
    const prep = manualPrep();
    const r = rig(prep.fn);
    await r.outbox.init();
    r.outbox.setOnline(true);
    const { ServerError } = await import('./server');
    r.server.postErrors.push(new ServerError('rejected', '22023'));
    await r.outbox.enqueue(item([video()]));
    await until(() => prep.calls.length === 1);
    prep.calls[0]!.answer(ready(prep.calls[0]!.f));
    await r.outbox.whenIdle();
    expect(r.outbox.snapshot().items[0]).toMatchObject({ state: 'held', held_reason: 'rejected' });
  });
});
