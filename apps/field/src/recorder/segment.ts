// Pure: one recorded clip -> the outbox `NewItem` for it (no IO). Used by ./controller after the clip's bytes are in
// the sandbox and hashed. A clip is one `media` message with one file, exactly like a single camera shot, so the
// office, thread, checklist ticks and the report pipeline treat it like any other evidence file.
import type { NewItem } from '../outbox/types';
import { buildNewItems, sandboxName, type PreparedFile } from '../capture/item';
import { RECORDING_SOURCE, segmentEvidenceType, segmentExt, segmentMime, segmentName, type RawSegment } from './session';

/** The open task and chosen category for the whole recording session (recordings need an open task, like photos). */
export interface SegmentContext {
  caseId: string;
  taskId: string;
  categoryCode: string | null;
  checklistItemId: string | null;
}

/** The clip's bytes once they are in the outbox sandbox (what is uploaded). */
export interface SegmentBytes {
  /** file:// inside the outbox sandbox. */
  localPath: string;
  /** SHA-256 of the sandbox file = the uploaded bytes (rule 3). */
  sha256: string;
  sizeBytes: number;
}

/** Sandbox file name for a clip: `<uuid>.<ext>` (the readable name is kept in original_filename). */
export const segmentSandboxName = (uuid: string, raw: Pick<RawSegment, 'mediaType'>): string =>
  sandboxName(uuid, segmentExt(raw.mediaType));

/**
 * D86: where a clip sits in its recording. `id` is the recording's UUID (the session id, or one the controller made when
 * the service's id is not a UUID); `part` counts only the clips that were queued (1, 2, ... with no gaps: a dropped clip
 * must not leave a hole, or the server would wait for the missing part forever).
 */
export interface SegmentPlace {
  recordingId: string;
  part: number;
}

/** Part length sent to the server: a whole number of ms, 1..3 600 000 (post_thread_message's range). */
export const partDurationMs = (ms: number): number =>
  Math.min(3_600_000, Math.max(1, Math.round(Number.isFinite(ms) ? ms : 1)));

/** The evidence file for one clip. device_captured_at = the clip's start; no GPS (background capture, app.json). */
export function buildSegmentFile(raw: RawSegment, bytes: SegmentBytes, ctx: SegmentContext, place?: SegmentPlace): PreparedFile {
  const part = place?.part ?? raw.index;
  return {
    local_path: bytes.localPath,
    sha256: bytes.sha256,
    size_bytes: bytes.sizeBytes,
    mime_type: segmentMime(raw.mediaType),
    ext: segmentExt(raw.mediaType),
    evidence_type: segmentEvidenceType(raw.mediaType),
    device_captured_at: new Date(Number.isFinite(raw.startedAtMs) ? raw.startedAtMs : Date.now()).toISOString(),
    gps: null,
    capture_time_source: 'shutter',
    capture_source: RECORDING_SOURCE,
    original_filename: segmentName(raw.mediaType, raw.startedAtMs, part),
    checklist_item_id: ctx.checklistItemId,
    ...(place ? { recording: { id: place.recordingId, part: place.part, duration_ms: partDurationMs(raw.durationMs) } } : {}),
  };
}

/** The outbox message for one clip (one file). Reuses buildNewItems so batching / validation stay in one place. */
export function buildSegmentItem(file: PreparedFile, ctx: SegmentContext): NewItem {
  const built = buildNewItems({ caseId: ctx.caseId, taskId: ctx.taskId, text: '', categoryCode: ctx.categoryCode, files: [file] });
  // one file + an open task always yields exactly one media item; guard so a future rule change surfaces loudly
  if (!built.ok || built.items.length !== 1) throw new Error('buildSegmentItem: clip did not build into one message');
  return built.items[0]!;
}
