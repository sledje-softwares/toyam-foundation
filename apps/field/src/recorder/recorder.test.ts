// Background recording: pure session decisions, the clip -> evidence-file builder, and the controller driven by a
// fake native engine + fake IO (no React Native, no real files). Mirrors the video.test.ts approach.
import { beforeEach, describe, expect, it } from 'vitest';
import type { NewItem } from '../outbox/types';
import { MAX_BYTES, MB } from '../capture/limits';
import {
  clampSegmentMs, clipsLine, DEFAULT_SEGMENT_MS, encoderSettings, estimateClipMb, formatElapsed, MAX_SEGMENT_MS,
  MIN_SEGMENT_MS, RECORDER_TEXT, segmentEvidenceType, segmentExt, segmentMime, segmentName, segmentSizeProblem,
  isUuid, usableSegment, type RawSegment,
} from './session';
import { buildSegmentFile, buildSegmentItem, partDurationMs, segmentSandboxName, type SegmentContext } from './segment';
import { RecorderController, type RecorderEngine, type RecorderIo, type RecorderStatus, type StartOptions } from './controller';

const CTX: SegmentContext = { caseId: 'case-1', taskId: 'task-1', categoryCode: 'DMG', checklistItemId: null };

const seg = (over: Partial<RawSegment> = {}): RawSegment => ({
  sessionId: 'sess-1', index: 1, uri: 'file:///cache/rec/seg-1.m4a', mediaType: 'audio',
  startedAtMs: Date.UTC(2026, 11, 10, 9, 30, 15), durationMs: 60_000, width: null, height: null, ...over,
});

// ---------------------------------------------------------------- session (pure)

describe('session: clip length and encoding', () => {
  it('clamps the clip length to the allowed range', () => {
    expect(clampSegmentMs(60_000)).toBe(60_000);
    expect(clampSegmentMs(1_000)).toBe(MIN_SEGMENT_MS);
    expect(clampSegmentMs(999_999_999)).toBe(MAX_SEGMENT_MS);
    expect(clampSegmentMs(Number.NaN)).toBe(DEFAULT_SEGMENT_MS);
  });

  it('maps a mode to its MP4 container, extension and evidence type', () => {
    expect(segmentMime('audio')).toBe('audio/mp4');
    expect(segmentMime('video')).toBe('video/mp4');
    expect(segmentExt('audio')).toBe('m4a');
    expect(segmentExt('video')).toBe('mp4');
    expect(segmentEvidenceType('audio')).toBe('audio');
    expect(segmentEvidenceType('video')).toBe('video');
  });

  it('builds a readable clip file name from the local start time and the clip number', () => {
    const ms = new Date(2026, 11, 10, 9, 30, 15).getTime(); // local time
    expect(segmentName('audio', ms, 1)).toBe('REC_20261210_093015_p1.m4a');
    expect(segmentName('video', ms, 12)).toBe('REC_20261210_093015_p12.mp4');
  });

  it('asks the native service for the keep-byte-for-byte video target (<= 3 Mbit/s, short edge <= 720)', () => {
    const v = encoderSettings('video');
    expect(v.video).toBe(true);
    expect(v.audio).toBe(true);
    expect(v.videoShortEdge).toBe(720);
    expect(v.videoBitrate).toBeLessThanOrEqual(3_000_000);
    expect(v.segmentMs).toBe(DEFAULT_SEGMENT_MS);
    const a = encoderSettings('audio', 5_000);
    expect(a.video).toBe(false);
    expect(a.segmentMs).toBe(MIN_SEGMENT_MS);
  });

  it('estimates a clip size (video is much larger than audio)', () => {
    expect(estimateClipMb('video', 60_000)).toBeGreaterThan(estimateClipMb('audio', 60_000));
    expect(estimateClipMb('audio', 60_000)).toBeGreaterThan(0);
  });
});

describe('session: which clips to keep', () => {
  it('drops a clip with no file or no recorded time', () => {
    expect(usableSegment({ uri: '', durationMs: 60_000 }, 1000)).toBe(false);
    expect(usableSegment({ uri: 'file:///x', durationMs: 0 }, 1000)).toBe(false);
    expect(usableSegment({ uri: 'file:///x', durationMs: 60_000 }, 0)).toBe(false);
    expect(usableSegment({ uri: 'file:///x', durationMs: 60_000 }, 1000)).toBe(true);
  });

  it('flags a clip over the server family cap', () => {
    expect(segmentSizeProblem('audio', 10 * MB)).toBeNull();
    expect(segmentSizeProblem('audio', MAX_BYTES.audio + 1)).toBe(RECORDER_TEXT.clipTooLarge);
    expect(segmentSizeProblem('video', 100 * MB)).toBeNull();
    expect(segmentSizeProblem('video', MAX_BYTES.video + 1)).toBe(RECORDER_TEXT.clipTooLarge);
  });
});

describe('session: labels', () => {
  it('formats elapsed time with an hour part only past an hour', () => {
    expect(formatElapsed(0)).toBe('00:00');
    expect(formatElapsed(75_000)).toBe('01:15');
    expect(formatElapsed(3_661_000)).toBe('1:01:01');
  });

  it('describes queued clips', () => {
    expect(clipsLine(0, true)).toBe('0 clips queued · recording…');
    expect(clipsLine(1, false)).toBe('1 clip queued');
    expect(clipsLine(3, false)).toBe('3 clips queued');
  });
});

// ---------------------------------------------------------------- segment (pure)

describe('segment: clip -> evidence file', () => {
  it('builds an audio evidence file with no GPS and the capture clock as the time', () => {
    const f = buildSegmentFile(seg(), { localPath: 'file:///outbox/u1.m4a', sha256: 'a'.repeat(64), sizeBytes: 1234 }, CTX);
    expect(f.evidence_type).toBe('audio');
    expect(f.mime_type).toBe('audio/mp4');
    expect(f.ext).toBe('m4a');
    expect(f.capture_source).toBe('camera');
    expect(f.capture_time_source).toBe('shutter');
    expect(f.gps).toBeNull();
    expect(f.sha256).toBe('a'.repeat(64));
    expect(f.local_path).toBe('file:///outbox/u1.m4a');
    expect(f.device_captured_at).toBe(new Date(seg().startedAtMs).toISOString());
    expect(f.original_filename).toMatch(/^REC_\d{8}_\d{6}_p1\.m4a$/);
  });

  it('builds a video evidence file', () => {
    const f = buildSegmentFile(seg({ mediaType: 'video', index: 2 }), { localPath: 'file:///outbox/u2.mp4', sha256: 'b'.repeat(64), sizeBytes: 9 }, CTX);
    expect(f.evidence_type).toBe('video');
    expect(f.mime_type).toBe('video/mp4');
    expect(f.original_filename).toMatch(/_p2\.mp4$/);
  });

  it('wraps a clip into one media message carrying the task and category', () => {
    const f = buildSegmentFile(seg(), { localPath: 'file:///outbox/u1.m4a', sha256: 'a'.repeat(64), sizeBytes: 1234 }, CTX);
    const item = buildSegmentItem(f, CTX);
    expect(item.kind).toBe('media');
    expect(item.case_id).toBe('case-1');
    expect(item.task_id).toBe('task-1');
    expect(item.category_code).toBe('DMG');
    expect(item.files).toHaveLength(1);
    expect(item.files[0]!.sha256).toBe('a'.repeat(64));
  });

  it('names the sandbox file <uuid>.<ext>', () => {
    expect(segmentSandboxName('0123abcd-0000-0000-0000-000000000000', { mediaType: 'video' })).toBe('0123abcd-0000-0000-0000-000000000000.mp4');
  });
});

// ---------------------------------------------------------------- controller (fakes)

class FakeEngine implements RecorderEngine {
  started: StartOptions[] = [];
  recording = false;
  startError: Error | null = null;
  private segCb: ((s: RawSegment) => void)[] = [];
  private stopCb: ((e: { sessionId: string; reason: string }) => void)[] = [];
  private errCb: ((e: { code: string; message: string }) => void)[] = [];
  async start(opts: StartOptions) {
    this.started.push(opts);
    if (this.startError) throw this.startError;
    this.recording = true;
    return { sessionId: 'sess-1' };
  }
  async stop() {
    this.recording = false;
  }
  isRecording() {
    return this.recording;
  }
  onSegment(cb: (s: RawSegment) => void) {
    this.segCb.push(cb);
    return () => {};
  }
  onStopped(cb: (e: { sessionId: string; reason: string }) => void) {
    this.stopCb.push(cb);
    return () => {};
  }
  onError(cb: (e: { code: string; message: string }) => void) {
    this.errCb.push(cb);
    return () => {};
  }
  state: RecorderStatus = { recording: false, video: false, sessionId: '', startedAtMs: 0, shortcut: false };
  private startCb: ((s: RecorderStatus) => void)[] = [];
  status() {
    return this.state;
  }
  onStarted(cb: (s: RecorderStatus) => void) {
    this.startCb.push(cb);
    return () => {};
  }
  emitStarted(s: RecorderStatus) {
    for (const cb of this.startCb) cb(s);
  }
  emit(s: RawSegment) {
    for (const cb of this.segCb) cb(s);
  }
  emitStopped(reason: string) {
    for (const cb of this.stopCb) cb({ sessionId: 'sess-1', reason });
  }
  emitError(code: string, message: string) {
    for (const cb of this.errCb) cb({ code, message });
  }
}

function makeIo() {
  const adopted: { from: string; name: string }[] = [];
  const removed: string[] = [];
  const io: RecorderIo & { size: number; shaFail: boolean } = {
    size: 1_000,
    shaFail: false,
    async adopt(from, name) {
      adopted.push({ from, name });
      return `file:///outbox/${name}`;
    },
    async sha256() {
      if (this.shaFail) throw new Error('hash failed');
      return 'a'.repeat(64);
    },
    async fileSize() {
      return this.size;
    },
    async remove(uri) {
      removed.push(uri);
    },
  };
  return { io, adopted, removed };
}

function makeController(engine: FakeEngine, io: RecorderIo) {
  const enqueued: NewItem[] = [];
  let uuidN = 0;
  let changes = 0;
  const controller = new RecorderController({
    engine,
    io,
    enqueue: async (item) => {
      enqueued.push(item);
    },
    uuid: () => `uuid-${++uuidN}`,
    outputDir: 'file:///cache/rec/',
    notify: (mode) => ({ title: 'Toyam Field', body: `Recording ${mode}` }),
    onChange: () => {
      changes++;
    },
  });
  return { controller, enqueued, changes: () => changes };
}

describe('controller: session lifecycle', () => {
  let engine: FakeEngine;
  beforeEach(() => {
    engine = new FakeEngine();
  });

  it('starts the service with the encoder settings, output dir and a visible notification', async () => {
    const { io } = makeIo();
    const { controller } = makeController(engine, io);
    await controller.start('video', CTX);
    expect(engine.started).toHaveLength(1);
    const opts = engine.started[0]!;
    expect(opts.video).toBe(true);
    expect(opts.audio).toBe(true);
    expect(opts.outputDir).toBe('file:///cache/rec/');
    expect(opts.notifTitle).toBe('Toyam Field');
    expect(opts.notifBody).toContain('video');
    // 'sess-1' is not a UUID: the recording gets one made on the phone (D86)
    expect(controller.snapshot()).toMatchObject({ recording: true, mode: 'video', sessionId: 'uuid-1' });
  });

  it('a start that the phone refuses leaves no session and reports it', async () => {
    const { io } = makeIo();
    const { controller } = makeController(engine, io);
    engine.startError = new Error('RECORD_AUDIO denied');
    await expect(controller.start('audio', CTX)).rejects.toThrow();
    expect(controller.snapshot()).toMatchObject({ recording: false, mode: null, problem: RECORDER_TEXT.cannotStart });
  });

  it('a second start while recording does nothing', async () => {
    const { io } = makeIo();
    const { controller } = makeController(engine, io);
    await controller.start('audio', CTX);
    await controller.start('video', CTX);
    expect(engine.started).toHaveLength(1);
  });
});

describe('controller: clips stream to the outbox', () => {
  let engine: FakeEngine;
  beforeEach(() => {
    engine = new FakeEngine();
  });

  it('queues one media message per usable clip, in order, moving it into the sandbox', async () => {
    const { io, adopted } = makeIo();
    const { controller, enqueued } = makeController(engine, io);
    await controller.start('audio', CTX);
    engine.emit(seg({ index: 1, uri: 'file:///cache/rec/a.m4a' }));
    engine.emit(seg({ index: 2, uri: 'file:///cache/rec/b.m4a' }));
    await controller.idle();
    expect(enqueued).toHaveLength(2);
    expect(enqueued[0]!.files[0]!.original_filename).toMatch(/_p1\.m4a$/);
    expect(enqueued[1]!.files[0]!.original_filename).toMatch(/_p2\.m4a$/);
    expect(adopted.map((a) => a.from)).toEqual(['file:///cache/rec/a.m4a', 'file:///cache/rec/b.m4a']);
    expect(adopted[0]!.name).toMatch(/\.m4a$/);
    expect(controller.snapshot().queued).toBe(2);
  });

  it('drops an empty clip without queuing it and removes the sandbox copy', async () => {
    const { io, removed } = makeIo();
    io.size = 0;
    const { controller, enqueued } = makeController(engine, io);
    await controller.start('audio', CTX);
    engine.emit(seg());
    await controller.idle();
    expect(enqueued).toHaveLength(0);
    expect(removed).toHaveLength(1);
    expect(controller.snapshot()).toMatchObject({ queued: 0, dropped: 1 });
  });

  it('drops a clip over the cap, flags it, and keeps recording', async () => {
    const { io, removed } = makeIo();
    io.size = MAX_BYTES.audio + 1;
    const { controller, enqueued } = makeController(engine, io);
    await controller.start('audio', CTX);
    engine.emit(seg());
    await controller.idle();
    expect(enqueued).toHaveLength(0);
    expect(removed).toHaveLength(1);
    expect(controller.snapshot()).toMatchObject({ dropped: 1, problem: RECORDER_TEXT.clipTooLarge, recording: true });
  });

  it('cleans up the sandbox copy when hashing a clip fails', async () => {
    const { io, removed } = makeIo();
    io.shaFail = true;
    const { controller, enqueued } = makeController(engine, io);
    await controller.start('audio', CTX);
    engine.emit(seg());
    await controller.idle();
    expect(enqueued).toHaveLength(0);
    expect(removed).toHaveLength(1);
  });

  it('ignores a stray clip that arrives after the session stopped', async () => {
    const { io } = makeIo();
    const { controller, enqueued } = makeController(engine, io);
    await controller.start('audio', CTX);
    engine.emitStopped('user');
    engine.emit(seg());
    await controller.idle();
    expect(enqueued).toHaveLength(0);
  });
});

describe('controller: stopping', () => {
  let engine: FakeEngine;
  beforeEach(() => {
    engine = new FakeEngine();
  });

  it('a user stop ends the session with no problem', async () => {
    const { io } = makeIo();
    const { controller } = makeController(engine, io);
    await controller.start('audio', CTX);
    await controller.stop();
    engine.emitStopped('user');
    expect(controller.snapshot()).toMatchObject({ recording: false, mode: null, problem: null });
  });

  it('a service-initiated stop (low storage, camera lost) tells the operator', async () => {
    const { io } = makeIo();
    const { controller } = makeController(engine, io);
    await controller.start('video', CTX);
    engine.emitStopped('low_storage');
    expect(controller.snapshot()).toMatchObject({ recording: false, problem: RECORDER_TEXT.stoppedEarly });
  });
});

// ---------------------------------------------------------------- D86: parts of one recording

describe('controller: recording id and part numbers (D86)', () => {
  const UUID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

  class UuidEngine extends FakeEngine {
    id = UUID.toUpperCase();
    override async start(opts: StartOptions) {
      await super.start(opts);
      return { sessionId: this.id };
    }
  }

  it('every part carries the session UUID (lower case), its part number and the length read by the service', async () => {
    const engine = new UuidEngine();
    const { io } = makeIo();
    const { controller, enqueued } = makeController(engine, io);
    await controller.start('audio', CTX);
    engine.emit(seg({ index: 1, durationMs: 60_012.4 }));
    engine.emit(seg({ index: 2, durationMs: 23_500 }));
    await controller.idle();
    expect(controller.snapshot().sessionId).toBe(UUID);
    expect(enqueued.map((i) => i.files[0]!.recording)).toEqual([
      { id: UUID, part: 1, duration_ms: 60_012 },
      { id: UUID, part: 2, duration_ms: 23_500 },
    ]);
  });

  it('a dropped clip leaves no hole: the next queued clip takes the next part number', async () => {
    const engine = new UuidEngine();
    const { io } = makeIo();
    const { controller, enqueued } = makeController(engine, io);
    await controller.start('audio', CTX);
    engine.emit(seg({ index: 1 }));
    engine.emit(seg({ index: 2, durationMs: 0 })); // no readable duration: unusable
    engine.emit(seg({ index: 3 }));
    await controller.idle();
    expect(enqueued.map((i) => i.files[0]!.recording?.part)).toEqual([1, 2]);
    expect(enqueued[1]!.files[0]!.original_filename).toMatch(/_p2\.m4a$/);
    expect(controller.snapshot().dropped).toBe(1);
  });

  it('a service id that is not a UUID is replaced by one made on the phone', async () => {
    const engine = new FakeEngine(); // answers 'sess-1'
    const { io } = makeIo();
    const enqueued: NewItem[] = [];
    const controller = new RecorderController({
      engine, io, enqueue: async (i) => { enqueued.push(i); }, uuid: () => '0f0e0d0c-0b0a-4909-8807-060504030201',
      outputDir: 'file:///cache/rec/', notify: () => ({ title: 't', body: 'b' }),
    });
    await controller.start('video', CTX);
    engine.emit(seg({ mediaType: 'video' }));
    await controller.idle();
    expect(enqueued[0]!.files[0]!.recording?.id).toBe('0f0e0d0c-0b0a-4909-8807-060504030201');
    expect(enqueued[0]!.files[0]!.capture_source).toBe('camera');
  });

  it('a new session starts again at part 1 with its own id', async () => {
    const engine = new UuidEngine();
    const { io } = makeIo();
    const { controller, enqueued } = makeController(engine, io);
    await controller.start('audio', CTX);
    engine.emit(seg());
    await controller.idle();
    engine.emitStopped('user');
    engine.id = '11111111-2222-4333-8444-555555555555';
    await controller.start('audio', CTX);
    engine.emit(seg());
    await controller.idle();
    expect(enqueued.map((i) => [i.files[0]!.recording?.id, i.files[0]!.recording?.part])).toEqual([
      [UUID, 1], ['11111111-2222-4333-8444-555555555555', 1],
    ]);
  });

  it('partDurationMs keeps the length inside the server range', () => {
    expect(partDurationMs(0)).toBe(1);
    expect(partDurationMs(Number.NaN)).toBe(1);
    expect(partDurationMs(99_999_999)).toBe(3_600_000);
    expect(isUuid(UUID)).toBe(true);
    expect(isUuid('sess-1')).toBe(false);
  });
});

describe('controller: recording started from the notification (D91)', () => {
  const running: RecorderStatus = { recording: true, video: true, sessionId: 's', startedAtMs: 5000, shortcut: true };

  it('shows it, counts its parts and lets the app stop it', async () => {
    const engine = new FakeEngine();
    const { controller, enqueued } = makeController(engine, makeIo().io);
    engine.emitStarted(running);
    expect(controller.snapshot()).toMatchObject({ recording: true, mode: 'video', startedAtMs: 5000 });
    controller.noteQueued(2);
    expect(controller.snapshot().queued).toBe(2);
    engine.recording = true;
    await controller.stop();
    expect(engine.recording).toBe(false);
    engine.emitStopped('user');
    expect(controller.snapshot()).toMatchObject({ recording: false, problem: null });
    expect(enqueued).toHaveLength(0); // its parts come through ./shortcut
  });

  it('is picked up when the app opens while it runs, and blocks a second start', async () => {
    const engine = new FakeEngine();
    engine.state = running;
    const { controller } = makeController(engine, makeIo().io);
    expect(controller.snapshot().recording).toBe(true);
    await controller.start('audio', CTX);
    expect(engine.started).toHaveLength(0);
  });
});
