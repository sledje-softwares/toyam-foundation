// D74 videos: keep vs compress, size refusals, media object, frame timing, the preparation with a fake engine.
import { describe, expect, it } from 'vitest';
import { checkFile, MB } from './limits';
import {
  averageBitrate, buildMedia, checkUpload, compressingText, displaySize, estimateOutputBytes, formatDuration, frameTimeMs,
  KEEP_MAX_BITRATE, MAX_VIDEO_ATTEMPTS, maxMinutes, parseRecordedAt, prepareVideo, screenVideo, targetBitrate, targetSize,
  TARGET_VIDEO_BITRATE, validMedia, VIDEO_INPUT_MAX_BYTES, VIDEO_TEXT, VIDEO_UPLOAD_MAX_BYTES, videoPlan, VideoPrepError,
  type VideoEngine, type VideoProbe,
} from './video';

const SHA = 'a'.repeat(64);
const NOW = Date.UTC(2026, 11, 1, 12);

const probe = (over: Partial<VideoProbe> = {}): VideoProbe => ({
  durationMs: 60_000, width: 1920, height: 1080, rotation: 0, bitrate: 17_000_000, containerMime: 'video/mp4',
  videoMime: 'video/avc', audioMime: 'audio/mp4a-latm', frameRate: 30, date: '20261130T101530.000Z', ...over,
});

describe('planning: keep or compress', () => {
  it('keeps an MP4 / H.264 video with a short edge <= 720 and <= 3 Mbit/s byte for byte', () => {
    expect(videoPlan(probe({ width: 1280, height: 720, bitrate: 2_000_000 }), 15 * MB, 'video/mp4')).toEqual({ action: 'keep' });
    expect(videoPlan(probe({ width: 720, height: 1280, bitrate: KEEP_MAX_BITRATE }), 22 * MB, 'video/mp4')).toEqual({ action: 'keep' });
  });

  it('compresses a phone recording (1080p, 17 Mbit/s) to 1280 x 720 at 2.5 Mbit/s', () => {
    const p = videoPlan(probe(), 125 * MB, 'video/mp4');
    expect(p).toMatchObject({ action: 'compress', options: { width: 1280, height: 720, videoBitrate: TARGET_VIDEO_BITRATE, maxFrameRate: 0 } });
  });

  it('compresses HEVC, MOV, a too high bitrate, unknown codecs and unknown bitrates', () => {
    const plan = (over: Partial<VideoProbe>, mime = 'video/mp4', size = 10 * MB) => videoPlan(probe({ width: 1280, height: 720, bitrate: 2_000_000, ...over }), size, mime).action;
    expect(plan({ videoMime: 'video/hevc' })).toBe('compress');
    expect(plan({}, 'video/quicktime')).toBe('compress');
    expect(plan({ containerMime: 'video/quicktime' })).toBe('compress');
    expect(plan({ bitrate: KEEP_MAX_BITRATE + 1 })).toBe('compress');
    expect(plan({ videoMime: null })).toBe('compress');
    expect(plan({ bitrate: null, durationMs: null })).toBe('compress');
    expect(plan({ width: null })).toBe('compress');
  });

  it('a portrait recording keeps its shape (upright size from the rotation flag)', () => {
    expect(displaySize({ width: 1920, height: 1080, rotation: 90 })).toEqual({ width: 1080, height: 1920 });
    expect(displaySize({ width: 1920, height: 1080, rotation: 270 })).toEqual({ width: 1080, height: 1920 });
    expect(displaySize({ width: 1920, height: 1080, rotation: 180 })).toEqual({ width: 1920, height: 1080 });
    expect(displaySize({ width: null, height: 1080, rotation: 0 })).toBeNull();
    const p = videoPlan(probe({ rotation: 90 }), 125 * MB, 'video/mp4');
    expect(p).toMatchObject({ action: 'compress', options: { width: 720, height: 1280 } });
  });

  it('never enlarges and keeps sizes even', () => {
    expect(targetSize(640, 360)).toEqual({ width: 640, height: 360 });
    expect(targetSize(3840, 2160)).toEqual({ width: 1280, height: 720 });
    expect(targetSize(1080, 2400)).toEqual({ width: 720, height: 1600 });
    expect(targetSize(1001, 563)).toEqual({ width: 1000, height: 562 });
    expect(targetSize(1440, 1080)).toEqual({ width: 960, height: 720 });
  });

  it('drops frames above 30 fps only', () => {
    expect(videoPlan(probe({ frameRate: 60 }), 125 * MB, 'video/mp4')).toMatchObject({ options: { maxFrameRate: 30 } });
    expect(videoPlan(probe({ frameRate: 30.3 }), 125 * MB, 'video/mp4')).toMatchObject({ options: { maxFrameRate: 0 } });
    expect(videoPlan(probe({ frameRate: null }), 125 * MB, 'video/mp4')).toMatchObject({ options: { maxFrameRate: 0 } });
  });

  it('asks for the source rate when it is thinner than 2.5 Mbit/s, never below 1 Mbit/s', () => {
    expect(targetBitrate(null)).toBe(2_500_000);
    expect(targetBitrate(8_000_000)).toBe(2_500_000);
    expect(targetBitrate(1_800_000)).toBe(1_800_000);
    expect(targetBitrate(300_000)).toBe(1_000_000);
    expect(averageBitrate({ bitrate: null, durationMs: 10_000 }, 5 * MB)).toBe(Math.round((5 * MB * 8 * 1000) / 10_000));
    expect(averageBitrate({ bitrate: null, durationMs: null }, 5 * MB)).toBeNull();
  });
});

describe('size limits', () => {
  it('accepts picked videos up to 2 GB (compressed later); others keep the server caps', () => {
    expect(checkFile('video/mp4', 1500 * MB, true)).toEqual({ ok: true });
    expect(checkFile('video/mp4', VIDEO_INPUT_MAX_BYTES, true)).toEqual({ ok: true });
    expect(checkFile('video/mp4', VIDEO_INPUT_MAX_BYTES + 1, true)).toMatchObject({ ok: false, reason: 'too_large', message: expect.stringContaining('2 GB') });
    expect(checkFile('video/mp4', 301 * MB)).toMatchObject({ ok: false, reason: 'too_large' }); // no media module: as before
    expect(checkFile('image/jpeg', 21 * MB, true)).toMatchObject({ ok: false, reason: 'too_large' });
    expect(checkFile('video/mp4', 0, true)).toMatchObject({ ok: false, reason: 'empty' });
  });

  it('refuses over 2 GB and a clip too long to fit 300 MB even compressed, with the minutes it may last', () => {
    expect(videoPlan(probe(), VIDEO_INPUT_MAX_BYTES + 1, 'video/mp4')).toEqual({ action: 'refuse', message: VIDEO_TEXT.inputTooLarge });
    const minutes = maxMinutes(TARGET_VIDEO_BITRATE);
    expect(minutes).toBe(14);
    const ok = videoPlan(probe({ durationMs: minutes * 60_000 }), 1900 * MB, 'video/mp4');
    expect(ok.action).toBe('compress');
    const long = videoPlan(probe({ durationMs: (minutes + 1) * 60_000 }), 1900 * MB, 'video/mp4');
    expect(long).toEqual({ action: 'refuse', message: expect.stringContaining(`about ${minutes} minutes`) });
  });

  it('a long thin MP4 the server would refuse as it is gets compressed (or refused), never kept', () => {
    const p = videoPlan(probe({ width: 1280, height: 720, bitrate: 2_000_000, durationMs: 25 * 60_000 }), 360 * MB, 'video/mp4');
    expect(p.action).toBe('refuse');
  });

  it('estimates the compressed size from the bitrate and duration', () => {
    const est = estimateOutputBytes(60_000, 2_500_000);
    expect(est).toBeGreaterThan((2_628_000 * 60) / 8);
    expect(est).toBeLessThan(21 * MB);
  });

  it('the compressed file must be <= 300 MB', () => {
    expect(checkUpload(VIDEO_UPLOAD_MAX_BYTES)).toEqual({ ok: true });
    expect(checkUpload(VIDEO_UPLOAD_MAX_BYTES + 1)).toEqual({ ok: false, message: expect.stringContaining('300 MB') });
    expect(checkUpload(0)).toEqual({ ok: false, message: VIDEO_TEXT.unusable });
  });

  it('at pick time: refuses what can never go and what the phone has no room to compress', () => {
    const reserve = 200 * MB;
    expect(screenVideo(probe(), 125 * MB, 'video/mp4', 2000 * MB, reserve, 0)).toMatchObject({ ok: true, plan: { action: 'compress' } });
    expect(screenVideo(probe(), 125 * MB, 'video/mp4', 210 * MB, reserve, 0)).toEqual({ ok: false, message: VIDEO_TEXT.noSpace });
    // a copy (not a move) into the sandbox needs room for the picked bytes too
    expect(screenVideo(probe(), 1200 * MB, 'video/mp4', 1300 * MB, reserve, 1200 * MB)).toEqual({ ok: false, message: VIDEO_TEXT.noSpace });
    expect(screenVideo(probe({ width: 1280, height: 720, bitrate: 2_000_000 }), 15 * MB, 'video/mp4', 250 * MB, reserve, 0)).toMatchObject({ ok: true, plan: { action: 'keep' } });
    expect(screenVideo(probe(), VIDEO_INPUT_MAX_BYTES + 1, 'video/mp4', 9e12, reserve, 0)).toEqual({ ok: false, message: VIDEO_TEXT.inputTooLarge });
  });
});

describe('media object', () => {
  const original = { sha256: SHA, size_bytes: 125 * MB, mime_type: 'video/mp4' };

  it('parses the MP4 creation time to ISO; placeholders and nonsense give null', () => {
    expect(parseRecordedAt('20261130T101530.000Z', NOW)).toBe('2026-11-30T10:15:30.000Z');
    expect(parseRecordedAt('20261130T101530Z', NOW)).toBe('2026-11-30T10:15:30.000Z');
    expect(parseRecordedAt('20261130T101530.5Z', NOW)).toBe('2026-11-30T10:15:30.500Z');
    expect(parseRecordedAt('2026-11-30T10:15:30+05:30', NOW)).toBe('2026-11-30T04:45:30.000Z');
    expect(parseRecordedAt('19040101T000000.000Z', NOW)).toBeNull();
    expect(parseRecordedAt('19700101T000000.000Z', NOW)).toBeNull();
    expect(parseRecordedAt('20261231T000000.000Z', NOW)).toBeNull(); // future
    expect(parseRecordedAt('20260231T000000.000Z', NOW)).toBeNull(); // 31 Feb
    expect(parseRecordedAt('2026-11-30T10:15:30', NOW)).toBeNull(); // no zone
    expect(parseRecordedAt('', NOW)).toBeNull();
    expect(parseRecordedAt(null, NOW)).toBeNull();
  });

  it('builds exactly the keys the server expects, upright size of the uploaded file', () => {
    const m = buildMedia({ uploaded: { durationMs: 61_234, width: 1280, height: 720, rotation: 90 }, recordedAt: '2026-11-30T10:15:30.000Z', original, transcoded: true });
    expect(m).toEqual({
      duration_ms: 61_234, width: 720, height: 1280, recorded_at: '2026-11-30T10:15:30.000Z',
      original_sha256: SHA, original_size_bytes: 125 * MB, original_mime: 'video/mp4', transcoded: true,
    });
    expect(Object.keys(m!).sort()).toEqual(['duration_ms', 'height', 'original_mime', 'original_sha256', 'original_size_bytes', 'recorded_at', 'transcoded', 'width']);
    expect(validMedia(m)).toBe(true);
  });

  it('integers only; unknown duration is 0; unknown size gives no object', () => {
    const m = buildMedia({ uploaded: { durationMs: 1000.6, width: 640, height: 360, rotation: 0 }, recordedAt: null, original, transcoded: false });
    expect(m?.duration_ms).toBe(1001);
    expect(buildMedia({ uploaded: { durationMs: null, width: 640, height: 360, rotation: 0 }, recordedAt: null, original, transcoded: false })?.duration_ms).toBe(0);
    expect(buildMedia({ uploaded: { durationMs: 1000, width: null, height: 360, rotation: 0 }, recordedAt: null, original, transcoded: false })).toBeNull();
  });

  it('validation refuses wrong shapes', () => {
    const good = buildMedia({ uploaded: { durationMs: 1000, width: 640, height: 360, rotation: 0 }, recordedAt: null, original, transcoded: false })!;
    expect(validMedia(good)).toBe(true);
    expect(validMedia({ ...good, extra: 1 })).toBe(false);
    expect(validMedia({ ...good, width: '640' })).toBe(false);
    expect(validMedia({ ...good, width: 640.5 })).toBe(false);
    expect(validMedia({ ...good, original_sha256: SHA.toUpperCase() })).toBe(false);
    expect(validMedia({ ...good, recorded_at: '20261130T101530.000Z' })).toBe(false);
    expect(validMedia({ ...good, recorded_at: '2026-11-30T10:15:30' })).toBe(false);
    expect(validMedia({ ...good, transcoded: 'yes' })).toBe(false);
    expect(validMedia({ ...good, original_mime: 'application/pdf' })).toBe(false);
    const { recorded_at: _drop, ...noRecorded } = good;
    expect(validMedia(noRecorded)).toBe(false);
    expect(validMedia(null)).toBe(false);
  });
});

describe('frame timing and tile texts', () => {
  it('the middle of the clip; 0 when the duration is unknown', () => {
    expect(frameTimeMs(61_000)).toBe(30_500);
    expect(frameTimeMs(1)).toBe(0);
    expect(frameTimeMs(null)).toBe(0);
    expect(frameTimeMs(0)).toBe(0);
  });

  it('formats durations like a player', () => {
    expect(formatDuration(83_000)).toBe('1:23');
    expect(formatDuration(5_000)).toBe('0:05');
    expect(formatDuration(400)).toBe('0:01');
    expect(formatDuration(725_400)).toBe('12:05');
    expect(formatDuration(3_723_000)).toBe('1:02:03');
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(0)).toBeNull();
    expect(formatDuration(Number.NaN)).toBeNull();
  });

  it('compressing texts', () => {
    expect(compressingText(0.452)).toBe('Compressing 45 %');
    expect(compressingText(0.452, true)).toBe('Compressing video 45 %');
    expect(compressingText(2)).toBe('Compressing 100 %');
  });
});

// ------------------------------------------------------------------ preparation with a fake engine

function fakeEngine(opts: {
  source?: Partial<VideoProbe>; output?: Partial<VideoProbe>; outSize?: number; free?: number;
  transcodeError?: Error; frameError?: boolean; frameSize?: { width: number; height: number };
} = {}) {
  const calls: string[] = [];
  const removed: string[] = [];
  const files = new Map<string, number>();
  const e: VideoEngine = {
    async probe(uri) {
      calls.push(`probe ${uri}`);
      return uri.includes('video-') ? probe({ width: 1280, height: 720, bitrate: 2_600_000, date: null, ...opts.output }) : probe(opts.source);
    },
    async transcode(uri, out, options, onProgress) {
      calls.push(`transcode ${uri} -> ${out} ${options.width}x${options.height}@${options.videoBitrate}`);
      onProgress(0.5);
      if (opts.transcodeError) throw opts.transcodeError;
      files.set(out, opts.outSize ?? 20 * MB);
    },
    async frame(uri, atMs, maxEdge) {
      calls.push(`frame ${uri} @${atMs} <=${maxEdge}`);
      if (opts.frameError) throw new Error('no frame');
      files.set('file:///cache/frame.jpg', 40_000);
      return { uri: 'file:///cache/frame.jpg', ...(opts.frameSize ?? { width: 512, height: 288 }) };
    },
    async sha256(uri) {
      return uri.includes('frame') ? 'f'.repeat(64) : 'b'.repeat(64);
    },
    async fileSize(uri) {
      return files.get(uri) ?? 0;
    },
    async freeBytes() {
      return opts.free ?? 8000 * MB;
    },
    async adopt(uri, name) {
      calls.push(`adopt ${uri} as ${name}`);
      return `file:///outbox/${name}`;
    },
    sandboxUri: (name) => `file:///outbox/${name}`,
    async remove(uri) {
      removed.push(uri);
    },
  };
  return { engine: e, calls, removed };
}

const picked = { local_path: 'file:///outbox/picked.mp4', sha256: SHA, size_bytes: 125 * MB, mime_type: 'video/mp4', ext: 'mp4' };
const FILE_ID = '00000000-0000-4000-8000-000000000001';
const run = (engine: VideoEngine, attempt = 0, progress?: (p: number) => void) =>
  prepareVideo(engine, picked, FILE_ID, { attempt, reserveBytes: 200 * MB, nowMs: NOW, onProgress: progress });

describe('prepareVideo', () => {
  it('compresses into the sandbox, describes the uploaded file and takes its middle frame', async () => {
    const r = fakeEngine();
    const seen: number[] = [];
    const res = await run(r.engine, 0, (p) => seen.push(p));
    expect(res).toMatchObject({
      kind: 'ready', transcoded: true,
      upload: { local_path: `file:///outbox/video-${FILE_ID}.mp4`, sha256: 'b'.repeat(64), size_bytes: 20 * MB, mime_type: 'video/mp4', ext: 'mp4' },
      media: { duration_ms: 60_000, width: 1280, height: 720, recorded_at: '2026-11-30T10:15:30.000Z', original_sha256: SHA, original_size_bytes: 125 * MB, original_mime: 'video/mp4', transcoded: true },
      frame: { width: 512, local_path: `file:///outbox/copy-${FILE_ID}-w512.jpg`, sha256: 'f'.repeat(64), size_bytes: 40_000, pixel_width: 512, pixel_height: 288, storage_path: null, attempts: 0 },
    });
    expect(seen).toEqual([0.5]);
    expect(r.calls).toEqual([
      'probe file:///outbox/picked.mp4',
      `transcode file:///outbox/picked.mp4 -> file:///outbox/video-${FILE_ID}.mp4 1280x720@2500000`,
      `probe file:///outbox/video-${FILE_ID}.mp4`,
      `frame file:///outbox/video-${FILE_ID}.mp4 @30000 <=512`,
      `adopt file:///cache/frame.jpg as copy-${FILE_ID}-w512.jpg`,
    ]);
    expect(r.removed).toEqual(['file:///cache/frame.jpg']);
  });

  it('keeps a small H.264 video byte for byte (original_sha256 = the uploaded hash) and frames it', async () => {
    const r = fakeEngine({ source: { width: 1280, height: 720, bitrate: 2_000_000 } });
    const small = { ...picked, size_bytes: 15 * MB };
    const res = await prepareVideo(r.engine, small, FILE_ID, { attempt: 0, reserveBytes: 200 * MB, nowMs: NOW });
    expect(res).toMatchObject({ kind: 'ready', transcoded: false, upload: small, media: { transcoded: false, original_sha256: SHA, width: 1280, height: 720 } });
    expect(r.calls.some((c) => c.startsWith('transcode'))).toBe(false);
    expect(r.calls).toContain('frame file:///outbox/picked.mp4 @30000 <=512');
  });

  it('refuses a compressed file over 300 MB and deletes it', async () => {
    const r = fakeEngine({ source: { durationMs: null }, outSize: VIDEO_UPLOAD_MAX_BYTES + 1 });
    const res = await run(r.engine);
    expect(res).toEqual({ kind: 'refused', message: expect.stringContaining('300 MB') });
    expect(r.removed).toContain(`file:///outbox/video-${FILE_ID}.mp4`);
  });

  it('refuses a clip too long before compressing it', async () => {
    const r = fakeEngine({ source: { durationMs: 40 * 60_000 } });
    const res = await run(r.engine);
    expect(res.kind).toBe('refused');
    expect(r.calls.some((c) => c.startsWith('transcode'))).toBe(false);
  });

  it('waits for space (to be tried again) instead of starting a transcode that cannot finish', async () => {
    const r = fakeEngine({ free: 100 * MB });
    await expect(run(r.engine)).rejects.toBeInstanceOf(VideoPrepError);
    expect(r.calls.some((c) => c.startsWith('transcode'))).toBe(false);
  });

  it('a failed transcode leaves no half file and is tried again; on the last try a file the server takes is sent as picked', async () => {
    const r = fakeEngine({ transcodeError: new Error('codec') });
    await expect(run(r.engine, 0)).rejects.toThrow('codec');
    expect(r.removed).toContain(`file:///outbox/video-${FILE_ID}.mp4`);
    const last = await run(r.engine, MAX_VIDEO_ATTEMPTS - 1);
    expect(last).toMatchObject({ kind: 'ready', transcoded: false, upload: picked, media: { transcoded: false, original_sha256: SHA } });
  });

  it('a video over 300 MB that cannot be compressed is never sent as picked', async () => {
    const r = fakeEngine({ transcodeError: new Error('codec') });
    const big = { ...picked, size_bytes: 900 * MB };
    await expect(prepareVideo(r.engine, big, FILE_ID, { attempt: MAX_VIDEO_ATTEMPTS - 1, reserveBytes: 0, nowMs: NOW })).rejects.toThrow('codec');
  });

  it('no frame when it cannot be made or is not a <= 512 px image (the video still goes)', async () => {
    expect(await run(fakeEngine({ frameError: true }).engine)).toMatchObject({ kind: 'ready', frame: null });
    const tooBig = fakeEngine({ frameSize: { width: 1024, height: 576 } });
    expect(await run(tooBig.engine)).toMatchObject({ kind: 'ready', frame: null });
    expect(tooBig.removed).toContain('file:///cache/frame.jpg');
  });

  it('frame at 0 when the uploaded file has no duration', async () => {
    const r = fakeEngine({ output: { durationMs: null } });
    const res = await run(r.engine);
    expect(r.calls).toContain(`frame file:///outbox/video-${FILE_ID}.mp4 @0 <=512`);
    expect(res).toMatchObject({ kind: 'ready', media: { duration_ms: 0 } });
  });
});
