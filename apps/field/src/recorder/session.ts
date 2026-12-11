// Background audio / video recording (field app): the operator starts a recording, a foreground service keeps it
// running while the app is backgrounded or the screen is locked, and each finished clip ("segment") is queued on the
// outbox as it is written, so clips keep streaming to the office while recording continues.
//
// This module is the PURE core (no React Native, no native module, no file IO), so every decision runs under vitest:
//   - how long a clip is, what it is encoded as, what the office sees as its file name;
//   - which segments are usable, and the caps the recorded file must stay under (same as evidence-upload);
//   - the encoder settings handed to the native service.
// The native service (modules/toyam-recorder) and the thin IO adapter (./native, ./controller) are untested here,
// like modules/toyam-media; the decisions they rely on live here.
//
// A recorded clip is a normal evidence file (capture_source 'camera' — a camera / mic capture, not a gallery pick):
//   - video is recorded H.264 + AAC MP4, short edge <= 720, ~2.5 Mbit/s, so the D74 pipeline keeps it byte for byte
//     (<= 3 Mbit/s threshold) and only adds a poster frame — no wasteful re-compression;
//   - audio is recorded AAC in MP4 (.m4a, audio/mp4), uploaded as is.
// Recordings carry no GPS: background location is blocked for this app (app.json), and a clip spans time and place;
// capture_time_source is 'shutter' (the real capture clock), like the in-app camera.
import type { CaptureSource, EvidenceType } from '../outbox/types';
import { MAX_BYTES, MB } from '../capture/limits';

export type RecordMode = 'audio' | 'video';

/** Target clip length. One clip = one outbox message, so it is also how often a clip starts uploading. */
export const DEFAULT_SEGMENT_MS = 60_000;
export const MIN_SEGMENT_MS = 10_000;
export const MAX_SEGMENT_MS = 10 * 60_000;

/** Recorded containers (both MP4): audio is AAC (.m4a, audio/mp4), video is H.264 + AAC (.mp4, video/mp4). */
export const AUDIO_MIME = 'audio/mp4';
export const VIDEO_MIME = 'video/mp4';

/** Video encoder target: at or under the D74 "keep byte for byte" thresholds, so a clip is never re-compressed. */
export const VIDEO_SHORT_EDGE = 720;
export const VIDEO_BITRATE = 2_500_000;
export const VIDEO_FRAME_RATE = 30;
/** Audio encoder target (both modes record audio). */
export const AUDIO_BITRATE = 128_000;
export const AUDIO_SAMPLE_RATE = 44_100;
export const AUDIO_CHANNELS = 1;

export const RECORDER_TEXT = {
  /** A clip grew past the server's cap (should not happen at these settings; the clip is dropped, recording goes on). */
  clipTooLarge: 'A recorded clip was too large to send and was skipped. Recording is still going.',
  /** The service could not be started (no microphone / camera permission, or the phone refused). */
  cannotStart: 'Recording could not start. Allow the microphone (and camera, for video) for Toyam Field and try again.',
  /** The service stopped on its own (phone low on storage, camera taken by another app, battery saver). */
  stoppedEarly: 'Recording stopped. The clips recorded so far are queued to the office.',
} as const;

/** What the native service reports for one finished clip. Any size/dimension may be unknown until the file is read. */
export interface RawSegment {
  /** Id of the whole recording session this clip belongs to (one start → stop). */
  sessionId: string;
  /** 1-based position in the session. */
  index: number;
  /** file:// URI of the clip in the app cache (moved into the outbox sandbox before it is queued). */
  uri: string;
  mediaType: RecordMode;
  /** Device clock (epoch ms) at the start of this clip. */
  startedAtMs: number;
  /** Clip length in ms, as the service measured it. */
  durationMs: number;
  width?: number | null;
  height?: number | null;
}

/** A UUID as post_thread_message checks it (recording_id). */
export const isUuid = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export const clampSegmentMs = (ms: number): number =>
  !Number.isFinite(ms) ? DEFAULT_SEGMENT_MS : Math.min(MAX_SEGMENT_MS, Math.max(MIN_SEGMENT_MS, Math.round(ms)));

export const segmentMime = (mode: RecordMode): string => (mode === 'video' ? VIDEO_MIME : AUDIO_MIME);
export const segmentExt = (mode: RecordMode): string => (mode === 'video' ? 'mp4' : 'm4a');
export const segmentEvidenceType = (mode: RecordMode): EvidenceType => (mode === 'video' ? 'video' : 'audio');
/** A recording is a live capture on the device, like a camera shot — never a gallery / shared file. */
export const RECORDING_SOURCE: CaptureSource = 'camera';

/** Original file name the office sees: `REC_<yyyymmdd_hhmmss>_pN.<ext>` (local device time of the clip's start). */
export function segmentName(mode: RecordMode, startedAtMs: number, index: number): string {
  const d = new Date(Number.isFinite(startedAtMs) ? startedAtMs : Date.now());
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `REC_${stamp}_p${Math.max(1, Math.round(index))}.${segmentExt(mode)}`;
}

/** A clip is worth queuing when it points at a real file and recorded some time. Empty / zero-length clips are dropped. */
export function usableSegment(raw: Pick<RawSegment, 'uri' | 'durationMs'>, sizeBytes: number): boolean {
  if (!raw.uri || !raw.uri.trim()) return false;
  if (!Number.isFinite(raw.durationMs) || raw.durationMs <= 0) return false;
  return Number.isInteger(sizeBytes) && sizeBytes > 0;
}

/** The recorded clip must stay under the server's family cap (audio 50 MB, video 300 MB). Returns a reason, else null. */
export function segmentSizeProblem(mode: RecordMode, sizeBytes: number): string | null {
  const cap = mode === 'video' ? MAX_BYTES.video : MAX_BYTES.audio;
  return sizeBytes > cap ? RECORDER_TEXT.clipTooLarge : null;
}

/** "MM:SS", or "H:MM:SS" past an hour; for the live elapsed label on the record screen. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

/** "3 clips sent · 1 recording" line for the record screen. */
export function clipsLine(queued: number, recording: boolean): string {
  const sent = `${queued} ${queued === 1 ? 'clip' : 'clips'} queued`;
  return recording ? `${sent} · recording…` : sent;
}

/** Settings handed to the native service at start (it may clamp to what the phone's encoder supports). */
export interface EncoderSettings {
  video: boolean;
  audio: boolean;
  segmentMs: number;
  videoShortEdge: number;
  videoBitrate: number;
  videoFrameRate: number;
  audioBitrate: number;
  audioSampleRate: number;
  audioChannels: number;
}

export function encoderSettings(mode: RecordMode, segmentMs = DEFAULT_SEGMENT_MS): EncoderSettings {
  return {
    video: mode === 'video',
    audio: true,
    segmentMs: clampSegmentMs(segmentMs),
    videoShortEdge: VIDEO_SHORT_EDGE,
    videoBitrate: VIDEO_BITRATE,
    videoFrameRate: VIDEO_FRAME_RATE,
    audioBitrate: AUDIO_BITRATE,
    audioSampleRate: AUDIO_SAMPLE_RATE,
    audioChannels: AUDIO_CHANNELS,
  };
}

/** Megabytes a clip of `ms` is expected to be, for the "about N MB per clip" hint. */
export function estimateClipMb(mode: RecordMode, segmentMs: number): number {
  const bitsPerSecond = (mode === 'video' ? VIDEO_BITRATE : 0) + AUDIO_BITRATE;
  const bytes = (bitsPerSecond / 8) * (clampSegmentMs(segmentMs) / 1000);
  return Math.max(0.1, Math.round((bytes / MB) * 10) / 10);
}
