// Outbox model (M5 5.7, D43). Pure types: no React Native imports, so the core runs under vitest.

/**
 * queued → uploading → stored (✓) → processed (✓✓) → seen (blue ✓✓); `held` = refused by the server
 * and waiting for office action. There is deliberately no "failed" state toward the user.
 */
export type ItemState = 'queued' | 'uploading' | 'stored' | 'processed' | 'seen' | 'held';

/** Why an item is held (internal; the UI shows "Waiting for the office" for all of them). */
export type HeldReason =
  | 'upload_window_closed' // D43 late-upload rule refused the file (single-file message)
  | 'rejected' // other server refusal (invalid input, duplicate, ...) — kept for the office / logs
  | 'drain_text' // remote sign-out: text-only messages are not drained
  | 'video'; // D74: a video that cannot be sent (too long even compressed, or not readable); `OutboxVideo.problem` says why

export type CaptureSource = 'camera' | 'gallery' | 'share';
/** D79: shutter = camera clock; exif = the file's own EXIF date; file = file modification time; received = none (pick time). */
export type CaptureTimeSource = 'shutter' | 'exif' | 'file' | 'received';
export type EvidenceType = 'photo' | 'video' | 'audio' | 'document';
export type MessageKind = 'text' | 'media' | 'voice';

export interface Gps {
  latitude: number;
  longitude: number;
  accuracy_m: number | null;
  /** D88: Android reported the fix as coming from a mock-location app. Never shown to the operator. */
  mocked?: boolean;
}

/** One OCR line in the documented evidence_ocr shape (docs/10): pixel box of the image that was read. */
export interface OcrBlock {
  text: string;
  /** [x, y, w, h] in pixels of the upright image that was read (the original, `OutboxOcr.source_width` long edge). */
  bbox: [number, number, number, number];
  conf: number | null;
  /** Reading-order index. */
  line: number;
}

/**
 * Text read on the phone from the original photo (D73; ML Kit, Latin + Devanagari) with a short description,
 * waiting for record_device_ocr(). Text is sent as read (D55: no masking before the report step).
 * Best effort and invisible to the operator, like the copies.
 */
export interface OutboxOcr {
  engine_version: string;
  lang: string | null;
  text: string;
  blocks: OcrBlock[];
  mean_confidence: number | null;
  /** "<tag or Photo/Document>; text read from the photo: ..." (<= 200 characters). */
  description: string;
  /**
   * Long edge in pixels of the upright image that was read (D73: the original, at most 2048 px for
   * photos the app compressed; a small picked image keeps its own size). Integer 256..8192. Results
   * saved by older app versions carry 1600 (they read the 1600 px copy).
   */
  source_width: number;
  /** Failed tries; dropped after MAX_COPY_ATTEMPTS like a copy. */
  attempts: number;
}

/** Copy widths (long edge, px) made since D73: 1024 for reports and the phone viewer, 512 for labelling and thumbnails. */
export type CopyWidth = 512 | 1024;
/** Copy widths made before D73; still in outbox items saved by an older app version (the server accepts them). */
export type LegacyCopyWidth = 384 | 1600;

/**
 * A shrunk JPEG copy of an image (D51, D73): 1024 px for reports, 512 px for labelling. A rebuildable cache,
 * not evidence: carries a small EXIF block (D79: GPS, known capture time, Orientation 1), shown to the operator only as thread thumbnails (src/thread), dropped silently when it cannot be made or
 * uploaded (the report then uses the original). Present on the file only while it still has to be sent.
 */
export interface OutboxCopy {
  width: CopyWidth | LegacyCopyWidth;
  /** file:// URI inside the outbox sandbox. */
  local_path: string;
  /** SHA-256 hex of the copy's own bytes. */
  sha256: string;
  size_bytes: number;
  pixel_width: number;
  pixel_height: number;
  /** Set once the PUT to R2 succeeded (only the record call is left). */
  storage_path: string | null;
  /** Failed tries; the copy is dropped after MAX_COPY_ATTEMPTS. */
  attempts: number;
}

/**
 * D74: what is sent with a video in post_thread_message (`media` key of the file object), because compressing drops the
 * container metadata. width / height / duration_ms are of the uploaded file, upright; the original_* fields describe the
 * file as it was picked (its SHA-256 computed on the phone).
 */
export interface MediaInfo {
  duration_ms: number;
  width: number;
  height: number;
  /** The source's creation time (ISO), null when it has none. */
  recorded_at: string | null;
  original_sha256: string;
  original_size_bytes: number;
  original_mime: string;
  /** false = the picked file is uploaded byte for byte. */
  transcoded: boolean;
}

/**
 * D74: a video's preparation on the phone. While `stage` is 'pending' the file fields (local_path, sha256, size, mime,
 * ext) describe the video as picked and the message waits; once 'ready' they describe the file to upload (the
 * compressed MP4 or the picked file kept as is). Absent on items saved before D74 or without the media module: sent as
 * picked, without `media` or a frame.
 */
export interface OutboxVideo {
  stage: 'pending' | 'ready';
  media: MediaInfo | null;
  /** The poster frame (512 px JPEG) was made; it waits in `copies` until recorded and is in the thread cache. */
  frame: boolean;
  /** Failed preparations (no space, transcode errors). */
  attempts: number;
  /** Set when the video cannot be sent (the item is held, reason 'video'); shown to the operator as is. */
  problem: string | null;
}

/**
 * D86: the recording a recorded part belongs to (src/recorder). Sent in post_thread_message as `recording_id`,
 * `recording_part` and `duration_ms`; absent on every other file and on parts saved by an app before D86.
 */
export interface OutboxRecording {
  /** The recorder session id (a UUID): every part of one start -> stop carries it. */
  id: string;
  /** 1, 2, ... with no gaps: the parts laid end to end make the recording's timeline. */
  part: number;
  /** Length of the part in ms (1..3 600 000). */
  duration_ms: number;
}

/** D79: place lookups tried by the outbox before a file goes without a place name. */
export const MAX_PLACE_TRIES = 3;

/** A copy is tried this many times (each failure counts) before it is dropped silently. */
export const MAX_COPY_ATTEMPTS = 6;

export interface OutboxFile {
  /** Local id (uuid). */
  id: string;
  /** file:// URI inside the app sandbox (documentDirectory/outbox/…), never the gallery. */
  local_path: string;
  /** SHA-256 hex, computed on the device (rule 3). */
  sha256: string;
  size_bytes: number;
  mime_type: string;
  /** Lower-case extension without the dot, e.g. "jpg". */
  ext: string;
  evidence_type: EvidenceType;
  /** Device clock (untrusted; the server only accepts it inside a server-clock window). */
  device_captured_at: string;
  /**
   * Where the file was captured: the phone's fix at the shutter for camera files; for gallery / shared files only
   * the file's own EXIF GPS (D79: never the phone's position when the file is picked; accuracy null).
   */
  gps: Gps | null;
  /** D79: place name of `gps` from the phone's geocoder; absent / null = not known (yet). */
  capture_place?: string | null;
  /** D88: camera shots only: the GPS used came from a mock-location app (sent as `location_mocked: true`; never shown on the phone). */
  location_mocked?: boolean;
  /** D88: camera shots only: signed network token (<= 5 min old when the shot was taken), opaque to the phone. */
  geo_token?: string;
  /** D79: failed place lookups before upload (the outbox gives up after MAX_PLACE_TRIES and sends coordinates only). */
  place_tries?: number;
  /** D79: where device_captured_at came from; absent on items saved before D79 (the server then stores null). */
  capture_time_source?: CaptureTimeSource;
  /** Audit only; gallery / shared files are not marked or blocked (D18). */
  capture_source: CaptureSource;
  original_filename: string | null;
  /** Checklist item the operator picked, if any. */
  checklist_item_id: string | null;
  exif?: Record<string, unknown>;
  device_info?: Record<string, unknown>;
  /**
   * Device OCR (gap 35): undefined = not read yet (or a file saved before OCR existed), null = nothing
   * to send (read failed, not a photo, already recorded or dropped), object = to record.
   */
  ocr?: OutboxOcr | null;
  /** D74: videos only (see OutboxVideo). */
  video?: OutboxVideo;
  /** D86: a part of a recording (audio / video from the recorder); kept on the phone after upload (src/recording/retained). */
  recording?: OutboxRecording;
  /** Shrunk copies still to send (photos; a video's poster frame); absent on items saved before copies existed. */
  copies?: OutboxCopy[];
  /** Set once the PUT to R2 succeeded; a stored file is never uploaded again. */
  storage_path: string | null;
  /** Upload progress of the current attempt (not persisted mid-file). */
  bytes_sent: number;
}

export interface OutboxItem {
  /** Created on the device; every retry reuses it (rule 6). */
  client_message_id: string;
  case_id: string;
  task_id: string | null;
  kind: MessageKind;
  caption: string | null;
  /** One-tap category chip (evidence_categories.code), applied to every file. */
  category_code: string | null;
  reply_to: string | null;
  files: OutboxFile[];
  state: ItemState;
  /** Device clock: when the operator pressed send. */
  created_at: string;
  attempts: number;
  last_attempt_at: string | null;
  /** Internal error reason, for logs only. Never shown as "failed". */
  last_error: string | null;
  held_reason: HeldReason | null;
  /** Server message id once stored (✓). */
  message_id: string | null;
  stored_at: string | null;
  /** Set on the per-file messages created by the late-upload split. */
  split_from: string | null;
}

/** What the UI passes to `enqueue`; the outbox adds ids and state. */
export interface NewItem {
  case_id: string;
  task_id: string | null;
  kind?: MessageKind;
  caption?: string | null;
  category_code?: string | null;
  reply_to?: string | null;
  files: Omit<OutboxFile, 'id' | 'storage_path' | 'bytes_sent'>[];
}

/** States that still hold data on the phone. */
export const PENDING_STATES: readonly ItemState[] = ['queued', 'uploading', 'held'];
export const isPending = (i: OutboxItem): boolean => PENDING_STATES.includes(i.state);
