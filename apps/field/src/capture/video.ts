// Videos on the phone (D74, 2026-12-01). Pure planning plus the preparation step with an injected engine (native
// adapter: src/media/native.ts, local Expo module modules/toyam-media), so all decisions run under vitest.
//
// - Gallery / shared videos are compressed before they are uploaded: MP4 (H.264 + AAC), short edge <= 720 px (aspect
//   kept, never enlarged, upright), ~2.5 Mbit/s, <= 30 fps, audio kept. A video that is already MP4 / H.264 with a
//   short edge <= 720 and an average bitrate <= ~3 Mbit/s is kept byte for byte.
// - Picked / shared videos are accepted up to 2 GB; the uploaded file must stay <= 300 MB (the server's cap): a video
//   whose compressed size would pass it is refused at once with a clear message.
// - With the file goes a `media` object (container metadata is lost by the transcode) and one poster frame: a JPEG,
//   upright, long edge <= 512, from the middle of the uploaded file, sent like a photo's 512 px copy.
import type { MediaInfo, OutboxCopy } from '../outbox/types';
import { MB, MAX_BYTES, normaliseMime } from './limits';
import { SHA256_HEX } from './hash';

/** Largest video the operator may pick or share (it is compressed before it goes). */
export const VIDEO_INPUT_MAX_BYTES = 2048 * MB;
/** Largest video the server takes (evidence-upload), so the largest file the phone uploads. */
export const VIDEO_UPLOAD_MAX_BYTES = MAX_BYTES.video;
export const TARGET_SHORT_EDGE = 720;
export const TARGET_VIDEO_BITRATE = 2_500_000;
/** Lowest bitrate asked for when the source itself is thinner than the target. */
export const MIN_VIDEO_BITRATE = 1_000_000;
/** A video at or under this average bitrate (and MP4 / H.264, short edge <= 720) is kept as it is. */
export const KEEP_MAX_BITRATE = 3_000_000;
export const MAX_FRAME_RATE = 30;
/** Audio is kept (AAC); this is only for the size estimate. */
export const AUDIO_BITRATE_ESTIMATE = 128_000;
/** Refuse when the estimate passes this share of the cap (encoders overshoot a little). */
export const ESTIMATE_MARGIN = 0.95;
export const FRAME_MAX_EDGE = 512;
export const FRAME_QUALITY = 0.8;
/** Failed preparations (transcode errors, no space) before the original is sent as is or the video is set aside. */
export const MAX_VIDEO_ATTEMPTS = 3;

/** Video types the server takes; the compressed file is always MP4. */
export const VIDEO_MIMES: readonly string[] = ['video/mp4', 'video/3gpp', 'video/quicktime', 'video/webm'];

export const VIDEO_TEXT = {
  inputTooLarge: 'This video is larger than 2 GB and cannot be sent. Trim it and try again.',
  noSpace: 'Not enough space on the phone to compress this video. Send saved files first, or free space on the phone.',
  unusable: 'This video could not be prepared for sending. Remove it and try another copy of the video.',
} as const;

export function tooLongText(maxMinutes: number): string {
  return `This video is too long to send (about ${maxMinutes} minutes at most). Trim it and try again.`;
}

export function uploadTooLargeText(): string {
  return `This video is still larger than ${VIDEO_UPLOAD_MAX_BYTES / MB} MB after compressing. Remove it and send a shorter clip.`;
}

/** What the platform reports about a video (any value may be unknown). width / height are of the stream, before rotation. */
export interface VideoProbe {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  rotation: number;
  /** Average bits per second of the whole file (container). */
  bitrate: number | null;
  containerMime: string | null;
  /** e.g. 'video/avc' (H.264), 'video/hevc'. */
  videoMime: string | null;
  audioMime: string | null;
  frameRate: number | null;
  /** Raw creation time (METADATA_KEY_DATE, e.g. "20261201T101530.000Z"). */
  date: string | null;
}

export interface TranscodeOptions {
  /** Upright size to scale to (0 = keep). */
  width: number;
  height: number;
  videoBitrate: number;
  /** > 0 drops frames down to this rate; 0 = keep the rate. */
  maxFrameRate: number;
}

export interface VideoEngine {
  probe(uri: string): Promise<VideoProbe>;
  /** Writes an MP4 to `outUri` (removed first); `onProgress` 0..1. Throws on failure (nothing usable left). */
  transcode(uri: string, outUri: string, options: TranscodeOptions, onProgress: (p: number) => void): Promise<void>;
  /** One upright JPEG frame in a temp file; long edge <= maxEdge. */
  frame(uri: string, atMs: number, maxEdge: number, quality: number): Promise<{ uri: string; width: number; height: number }>;
  sha256(uri: string): Promise<string>;
  fileSize(uri: string): Promise<number>;
  freeBytes(): Promise<number>;
  /** Copy a temp file into the outbox sandbox under `name`; returns its sandbox URI. */
  adopt(uri: string, name: string): Promise<string>;
  /** Sandbox URI for a file the engine writes itself (the compressed video). */
  sandboxUri(name: string): string;
  remove(uri: string): Promise<void>;
}

// ------------------------------------------------------------------ planning

const posInt = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Upright size: the stream size, swapped for a 90 / 270 degree rotation flag. */
export function displaySize(p: Pick<VideoProbe, 'width' | 'height' | 'rotation'>): { width: number; height: number } | null {
  if (!posInt(p.width) || !posInt(p.height)) return null;
  const r = (((Math.round(p.rotation) % 360) + 360) % 360);
  return r === 90 || r === 270 ? { width: p.height, height: p.width } : { width: p.width, height: p.height };
}

/** Average bits per second: the container's figure, else size × 8 / duration; null when neither is known. */
export function averageBitrate(p: Pick<VideoProbe, 'bitrate' | 'durationMs'>, sizeBytes: number): number | null {
  if (posInt(p.bitrate)) return p.bitrate;
  if (posInt(p.durationMs) && sizeBytes > 0) return Math.round((sizeBytes * 8 * 1000) / p.durationMs);
  return null;
}

const even = (n: number): number => Math.max(2, Math.floor(n / 2) * 2);

/** Scale so the short edge is at most `maxShort` (aspect kept, never enlarged); even sizes for the encoder. */
export function targetSize(width: number, height: number, maxShort = TARGET_SHORT_EDGE): { width: number; height: number } {
  const short = Math.min(width, height);
  const s = short > maxShort ? maxShort / short : 1;
  return { width: even(Math.round(width * s)), height: even(Math.round(height * s)) };
}

/** 2.5 Mbit/s, or the source's own rate when it is thinner (never below 1 Mbit/s: H.264 needs more than HEVC). */
export function targetBitrate(sourceAverage: number | null): number {
  if (!posInt(sourceAverage)) return TARGET_VIDEO_BITRATE;
  return Math.min(TARGET_VIDEO_BITRATE, Math.max(MIN_VIDEO_BITRATE, Math.round(sourceAverage)));
}

/** Expected size of the compressed file (video + audio + 3 % container), in bytes. */
export function estimateOutputBytes(durationMs: number, videoBitrate: number): number {
  return Math.ceil((((videoBitrate + AUDIO_BITRATE_ESTIMATE) * durationMs) / 1000 / 8) * 1.03) + 64 * 1024;
}

/** Longest clip (whole minutes) that fits the cap at this video bitrate. */
export function maxMinutes(videoBitrate: number): number {
  return Math.floor((VIDEO_UPLOAD_MAX_BYTES * ESTIMATE_MARGIN * 8) / 1.03 / (videoBitrate + AUDIO_BITRATE_ESTIMATE) / 60);
}

export type VideoPlan =
  | { action: 'keep' }
  | { action: 'compress'; options: TranscodeOptions; estimatedBytes: number | null }
  | { action: 'refuse'; message: string };

/** Keep or compress (D74), or refuse a video that can never fit the server's cap. */
export function videoPlan(p: VideoProbe, sizeBytes: number, mime: string): VideoPlan {
  if (sizeBytes > VIDEO_INPUT_MAX_BYTES) return { action: 'refuse', message: VIDEO_TEXT.inputTooLarge };
  const shown = displaySize(p);
  const avg = averageBitrate(p, sizeBytes);
  const mp4 = normaliseMime(mime) === 'video/mp4' && (p.containerMime === null || normaliseMime(p.containerMime) === 'video/mp4');
  const keep = mp4 && p.videoMime === 'video/avc' && shown !== null && Math.min(shown.width, shown.height) <= TARGET_SHORT_EDGE &&
    avg !== null && avg <= KEEP_MAX_BITRATE && sizeBytes <= VIDEO_UPLOAD_MAX_BYTES;
  if (keep) return { action: 'keep' };
  const size = shown ? targetSize(shown.width, shown.height) : { width: 0, height: 0 };
  const videoBitrate = targetBitrate(avg);
  const options: TranscodeOptions = {
    width: size.width,
    height: size.height,
    videoBitrate,
    maxFrameRate: posInt(p.frameRate) && p.frameRate > MAX_FRAME_RATE + 0.5 ? MAX_FRAME_RATE : 0,
  };
  const estimatedBytes = posInt(p.durationMs) ? estimateOutputBytes(p.durationMs, videoBitrate) : null;
  if (estimatedBytes !== null && estimatedBytes > VIDEO_UPLOAD_MAX_BYTES * ESTIMATE_MARGIN) {
    return { action: 'refuse', message: tooLongText(maxMinutes(videoBitrate)) };
  }
  return { action: 'compress', options, estimatedBytes };
}

/** Free space the preparation needs beyond what is already on the phone: the compressed file plus the guard's reserve. */
export function spaceNeeded(plan: VideoPlan, reserveBytes: number): number {
  if (plan.action !== 'compress') return reserveBytes;
  return (plan.estimatedBytes ?? VIDEO_UPLOAD_MAX_BYTES) + reserveBytes;
}

/** The compressed file must fit the server's cap. */
export function checkUpload(sizeBytes: number): { ok: true } | { ok: false; message: string } {
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) return { ok: false, message: VIDEO_TEXT.unusable };
  return sizeBytes > VIDEO_UPLOAD_MAX_BYTES ? { ok: false, message: uploadTooLargeText() } : { ok: true };
}

/** The poster frame is taken from the middle; 0 (the first frame) when the duration is unknown. */
export function frameTimeMs(durationMs: number | null | undefined): number {
  return posInt(durationMs) ? Math.floor(durationMs / 2) : 0;
}

// ------------------------------------------------------------------ media object

/**
 * The source's creation time as ISO, or null. Accepts the MP4 form "20261201T101530.000Z" (also without
 * milliseconds) and ISO strings; MP4's "no date" (1904 / 1970) and anything after now + 1 day give null.
 */
export function parseRecordedAt(raw: string | null | undefined, nowMs: number): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?Z$/.exec(s);
  const ms = m
    ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!, m[7] ? +m[7].padEnd(3, '0') : 0)
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s) ? Date.parse(s) : NaN;
  if (!Number.isFinite(ms)) return null;
  if (m) {
    // Date.UTC rolls 31 Feb over to March: refuse instead of guessing
    const d = new Date(ms);
    if (d.getUTCMonth() !== +m[2]! - 1 || d.getUTCDate() !== +m[3]!) return null;
  }
  if (ms < Date.UTC(2000, 0, 1) || ms > nowMs + 86_400_000) return null;
  return new Date(ms).toISOString();
}

/** What toISOString() writes: ISO 8601 with Z (the server also takes offsets; never the MP4 "20261201T101530.000Z" form). */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Shape check of the `media` object sent with a video (the server checks it again). */
export function validMedia(m: unknown): m is MediaInfo {
  if (!m || typeof m !== 'object') return false;
  const o = m as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(',');
  if (keys !== 'duration_ms,height,original_mime,original_sha256,original_size_bytes,recorded_at,transcoded,width') return false;
  return isInt(o.duration_ms, 0, 24 * 3_600_000) &&
    isInt(o.width, 1, 8192) && isInt(o.height, 1, 8192) &&
    (o.recorded_at === null || (typeof o.recorded_at === 'string' && ISO.test(o.recorded_at) && Number.isFinite(Date.parse(o.recorded_at)))) &&
    typeof o.original_sha256 === 'string' && SHA256_HEX.test(o.original_sha256) &&
    isInt(o.original_size_bytes, 1, VIDEO_INPUT_MAX_BYTES) &&
    typeof o.original_mime === 'string' && VIDEO_MIMES.includes(o.original_mime) &&
    typeof o.transcoded === 'boolean';
}

/**
 * The `media` object for the uploaded file (upright size and duration of that file; duration 0 when unknown), or null
 * when the size is unknown (the object cannot be complete). For a file kept as picked, original_sha256 is the uploaded
 * file's own hash (same bytes).
 */
export function buildMedia(args: {
  uploaded: Pick<VideoProbe, 'durationMs' | 'width' | 'height' | 'rotation'>;
  recordedAt: string | null;
  original: { sha256: string; size_bytes: number; mime_type: string };
  transcoded: boolean;
}): MediaInfo | null {
  const shown = displaySize(args.uploaded);
  const m: MediaInfo = {
    duration_ms: posInt(args.uploaded.durationMs) ? Math.round(args.uploaded.durationMs) : 0,
    width: shown?.width ?? 0,
    height: shown?.height ?? 0,
    recorded_at: args.recordedAt,
    original_sha256: args.original.sha256.toLowerCase(),
    original_size_bytes: args.original.size_bytes,
    original_mime: normaliseMime(args.original.mime_type),
    transcoded: args.transcoded,
  };
  return validMedia(m) ? m : null;
}

// ------------------------------------------------------------------ preparing one video in the outbox

/** The file as it was picked (sandbox copy; its hash is the `original_sha256`). */
export interface PickedVideo {
  local_path: string;
  sha256: string;
  size_bytes: number;
  mime_type: string;
  ext: string;
}

export type VideoResult =
  | {
      kind: 'ready';
      /** What is uploaded: the compressed MP4, or the picked file kept as it is. */
      upload: PickedVideo;
      transcoded: boolean;
      media: MediaInfo | null;
      /** Poster frame as a 512 px copy; null when it could not be made (the thread then shows the chip). */
      frame: OutboxCopy | null;
    }
  | { kind: 'refused'; message: string };

export class VideoPrepError extends Error {}

/**
 * Check, compress when needed, describe and frame one video already in the sandbox. `attempt` = earlier failed tries:
 * on the last allowed try a video that cannot be compressed is sent as picked when the server would take it.
 * Throws VideoPrepError (or the engine's error) when it should be tried again later; never leaves a half file.
 */
export async function prepareVideo(
  engine: VideoEngine, v: PickedVideo, fileId: string, opts: { attempt: number; reserveBytes: number; nowMs: number; onProgress?: (p: number) => void },
): Promise<VideoResult> {
  const source = await engine.probe(v.local_path);
  const plan = videoPlan(source, v.size_bytes, v.mime_type);
  if (plan.action === 'refuse') return { kind: 'refused', message: plan.message };
  const recordedAt = parseRecordedAt(source.date, opts.nowMs);
  const lastTry = opts.attempt + 1 >= MAX_VIDEO_ATTEMPTS;
  const keepable = VIDEO_MIMES.includes(normaliseMime(v.mime_type)) && v.size_bytes <= VIDEO_UPLOAD_MAX_BYTES;

  let upload: PickedVideo = v;
  let uploaded: Pick<VideoProbe, 'durationMs' | 'width' | 'height' | 'rotation'> = source;
  let transcoded = false;
  if (plan.action === 'compress') {
    if ((await engine.freeBytes()) < spaceNeeded(plan, opts.reserveBytes)) throw new VideoPrepError('no_space');
    const out = engine.sandboxUri(`video-${fileId.toLowerCase().replace(/[^0-9a-f-]/g, '')}.mp4`);
    let done = false;
    try {
      await engine.transcode(v.local_path, out, plan.options, (p) => opts.onProgress?.(Math.max(0, Math.min(1, p))));
      done = true;
    } catch (e) {
      await engine.remove(out).catch(() => {});
      if (!(lastTry && keepable)) throw e;
    }
    if (done) {
      const size = await engine.fileSize(out);
      const check = checkUpload(size);
      if (!check.ok) {
        await engine.remove(out).catch(() => {});
        return { kind: 'refused', message: check.message };
      }
      try {
        upload = { local_path: out, sha256: await engine.sha256(out), size_bytes: size, mime_type: 'video/mp4', ext: 'mp4' };
      } catch (e) {
        await engine.remove(out).catch(() => {});
        throw e;
      }
      transcoded = true;
      try {
        uploaded = await engine.probe(out);
      } catch {
        // the planned size and the source's duration describe it well enough
        uploaded = { durationMs: source.durationMs, width: plan.options.width || null, height: plan.options.height || null, rotation: 0 };
      }
    }
  }

  const media = buildMedia({ uploaded, recordedAt, original: v, transcoded });
  const frame = await makeFrame(engine, upload.local_path, uploaded.durationMs, fileId);
  return { kind: 'ready', upload, transcoded, media, frame };
}

/** The poster frame from the uploaded file, as a 512 px copy in the sandbox. Never throws (null = no frame). */
export async function makeFrame(engine: VideoEngine, uri: string, durationMs: number | null, fileId: string): Promise<OutboxCopy | null> {
  let tmp: string | null = null;
  try {
    const shot = await engine.frame(uri, frameTimeMs(durationMs), FRAME_MAX_EDGE, FRAME_QUALITY);
    tmp = shot.uri;
    if (!posInt(shot.width) || !posInt(shot.height) || Math.max(shot.width, shot.height) > FRAME_MAX_EDGE) return null;
    const size = await engine.fileSize(shot.uri);
    if (!posInt(size) || size > 3 * MB) return null;
    const sha256 = await engine.sha256(shot.uri);
    const local = await engine.adopt(shot.uri, `copy-${fileId.toLowerCase().replace(/[^0-9a-f-]/g, '')}-w512.jpg`);
    return { width: 512, local_path: local, sha256, size_bytes: size, pixel_width: shot.width, pixel_height: shot.height, storage_path: null, attempts: 0 };
  } catch {
    return null;
  } finally {
    if (tmp) await engine.remove(tmp).catch(() => {});
  }
}

// ------------------------------------------------------------------ pick time

/**
 * At pick / share time: refuse at once what can never be sent (over 2 GB, too long even compressed) or what the phone
 * has no room to compress. `copyBytes` = bytes the copy into the sandbox adds (0 when the file is moved).
 */
export function screenVideo(p: VideoProbe, sizeBytes: number, mime: string, freeBytes: number, reserveBytes: number, copyBytes: number): { ok: true; plan: VideoPlan } | { ok: false; message: string } {
  const plan = videoPlan(p, sizeBytes, mime);
  if (plan.action === 'refuse') return { ok: false, message: plan.message };
  if (freeBytes < spaceNeeded(plan, reserveBytes) + copyBytes) return { ok: false, message: VIDEO_TEXT.noSpace };
  return { ok: true, plan };
}

// ------------------------------------------------------------------ thread tile

/** "1:23", "12:05", "1:02:03"; null when unknown (the pill is hidden). */
export function formatDuration(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  const total = Math.max(1, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "Compressing 45 %" (chip) / "Compressing video 45 %" (where the message waits). */
export const compressingText = (p: number, long = false): string =>
  `Compressing ${long ? 'video ' : ''}${Math.round(Math.max(0, Math.min(1, p)) * 100)} %`;
