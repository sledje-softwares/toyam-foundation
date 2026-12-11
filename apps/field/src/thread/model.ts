// Thread view model (docs/11 "Thread attachments"; docs/14 gaps 6, 7, 9, 30). Pure: no React Native imports.
//
// One list of rows built from three sources:
//   - server messages (case_messages under RLS) with their files (evidence rows of those messages),
//   - outbox items of this case (saved on the phone, being sent, or just stored),
//   - "delivered" items: outbox rows the engine already pruned whose server copy has not been fetched yet.
// A row is keyed by client_message_id whenever there is one, so an outbox item and the server message it
// becomes are the same React row: no flicker, no gap between "left the outbox" and "fetched".
import type { Msg } from '../cache/caseCache';
import { formatBytes, HELD_TEXT } from '../outbox/selectors';
import { tickRank } from '../outbox/stateMachine';
import { isPending, type OutboxFile, type OutboxItem } from '../outbox/types';
import { locationLine, type LocationRow } from '../../../../supabase/functions/_shared/location/line.ts';
import { FULL_WIDTHS, THUMB_WIDTHS } from './sources';
import { compressingText, formatDuration } from '../capture/video';
import type { RecordingView } from '../recording/group';

/** v_evidence_processing.state */
export type ProcState = 'none' | 'pending' | 'processing' | 'failed' | 'done';

/** An evidence row of a thread message, as the field app reads it (RLS: own files + visible office files). */
export interface ServerFile {
  id: string;
  message_id: string;
  evidence_type: string;
  mime_type: string | null;
  size_bytes: number | null;
  original_filename: string | null;
  sha256: string | null;
  /** Widths of the shrunk copies the caller can read (evidence_derivatives; [] before the policy exists). */
  copies: number[];
  processing: ProcState;
  /** Active labels (D54): category and description only; never confidence or model (rule 4). Absent in old caches. */
  labels?: FileLabel[];
  /** Comments on the file (evidence_comments, D54). Absent in old caches. */
  comments?: ServerComment[];
  /** D74: a video's duration (evidence.media_info.duration_ms); absent / null when unknown. */
  duration_ms?: number | null;
  /** Who sent the file (evidence.captured_by; null for insurer attachments). Absent in old caches. */
  captured_by?: string | null;
  /** Server time the file was stored ("sent 5 Dec, 14:02" in "Deleted by me"). Absent in old caches. */
  created_at?: string | null;
  /**
   * D80: set while the operator who sent the file has deleted it (RLS: only the sender still reads it, for the
   * "Deleted by me" list). Never in the thread. Absent in old caches / before 20261208200000 (= not deleted).
   */
  deleted_at?: string | null;
  /** D83: the file's task, origin and checklist item (absent in old caches). */
  task_id?: string | null;
  capture_source?: string | null;
  checklist_item_id?: string | null;
  /** D79: what the location line is made from (evidence columns); absent in old caches / when the read failed. */
  location?: LocationRow;
  /**
   * D86: a recorded part (capture_source camera) or a cut file (recording_cut, part = crop number); absent / null on
   * every other file, in old caches and before 20261210110000.
   */
  recording_id?: string | null;
  recording_part?: number | null;
  recording_duration_ms?: number | null;
  /** D86: the server hides this part (outside every crop of the latest save); only its uploader still reads it. */
  cropped_out_at?: string | null;
  /** D86: the part's content was erased after the cut (always with cropped_out_at). */
  content_erased_at?: string | null;
}

/** One active evidence_labels row as the operator sees it (no confidence, model, pipeline version or OCR). */
export interface FileLabel {
  code: string | null;
  name: string;
  /** label_source: operator | filename_rule | text_rule | model | llm | human */
  source: string;
  description: string | null;
  /** D56: verbatim transcript of a written statement (first row of an LLM answer). Only set when there is one; absent in old caches. */
  transcript?: string;
  /** D75: English translation of a non-English transcript, same row. Only set when there is one; absent in old caches. */
  transcriptEn?: string;
  /** D78: important details the AI read from the file (registration no., odometer, ...), same row. Absent when none / in old caches. */
  details?: FileDetail[];
  /** D84: the AI's answer to the task's intention, same row. Absent when the file was not checked against one / in old caches. */
  intention?: { answered: IntentionVerdict; note: string | null };
}

/** D84: does the file answer its task's intention. */
export const INTENTION_VERDICTS = ['yes', 'partly', 'no', 'not_applicable'] as const;
export type IntentionVerdict = typeof INTENTION_VERDICTS[number];

/** One detail read by the AI (v_field_evidence_labels.details). */
export interface FileDetail {
  kind: string;
  value: string;
  label: string | null;
}

/** One evidence_comments row (part of the file, not a thread message). */
export interface ServerComment {
  id: string;
  body: string;
  author_id: string | null;
  created_at: string;
  client_comment_id: string | null;
}

export type FileKind = 'image' | 'video' | 'audio' | 'document';
/**
 * Per-file progress while the message is on the phone; `duplicate` = the case already held this file (the
 * server kept the message without a new copy, rule 6). null = server file (nothing pending).
 */
export type FileState = 'waiting' | 'sending' | 'sent' | 'held' | 'duplicate' | null;

export interface LocalSources {
  /** The original in the outbox sandbox (only while the message is still pending; deleted after ✓). */
  original: string | null;
  /** Thumbnail copy on the phone: 512 px (384 px in items saved by an app before D73). */
  w512: string | null;
  /** Viewer copy on the phone: 1024 px (1600 px before D73). */
  w1024: string | null;
}

export interface ThreadFile {
  /** Stable across delivery: the file's SHA-256 (same on the phone and on the server), else the evidence / local id. */
  key: string;
  sha256: string | null;
  evidenceId: string | null;
  kind: FileKind;
  name: string;
  sizeBytes: number | null;
  mime: string | null;
  local: LocalSources | null;
  copies: number[];
  state: FileState;
  /** 0–1 while sending. */
  progress: number | null;
  /** Server files only (D54): what the office's reading found, and comments; [] / null while on the phone. */
  labels: FileLabel[];
  comments: ServerComment[];
  processing: ProcState | null;
  /** D74: a video whose poster frame exists (on the phone or as the server's 512 px copy): shown as a tile. */
  frame: boolean;
  /** D74: video duration in ms; null when unknown. */
  durationMs: number | null;
  /** D74: 0–1 while the video is being compressed on the phone; null otherwise. */
  compressing: number | null;
  /** D80: who sent a server file (evidence.captured_by); absent when not read (old cache) or on the phone. */
  capturedBy?: string | null;
  /** D83: server files only (absent on the phone's copies and in old caches): task, origin, checklist item. */
  taskId?: string | null;
  captureSource?: string | null;
  checklistItemId?: string | null;
  /** D79: "26.8467, 80.9462 · Hazratganj, Lucknow · 07 Dec 2026, 14:32" / "No location · …"; null = no line. */
  location: string | null;
  /** D86: a recorded part / cut file: its recording and part (crop) number. Absent on every other file. */
  recording?: { id: string; part: number };
}

export type Tick = 'clock' | 'stored' | 'processed' | 'seen';

export interface ThreadRow {
  key: string;
  messageId: string | null;
  clientMessageId: string | null;
  mine: boolean;
  kind: Msg['kind'];
  text: string | null;
  withdrawn: boolean;
  /** Server time for stored messages, phone time for items still on the phone. */
  at: string;
  /** Photos (the viewer's list; index = viewer index). */
  images: ThreadFile[];
  /** The grid: photos and videos with a frame (D74), in the message's order. */
  tiles: ThreadFile[];
  /** Chips: everything that is not a tile. */
  others: ThreadFile[];
  fileCount: number;
  /** Own messages only. */
  tick: Tick | null;
  /** Own messages: where the message is, changing in place ("Saved on this phone" → "Sending 2 of 5 files" → "Sent" → "Processed"). */
  label: string | null;
  /** Why an item is stuck on the phone (gap 30); null when all is normal and once stored. */
  status: string | null;
  /** True while the item is on the phone: tapping the row opens the 🕓 sheet. */
  pending: boolean;
  /** Show "Retry" (send now): stuck on the phone with a reason, and online. */
  retry: boolean;
  /** Some of the phone's files were already on the case (shown as "Already sent earlier"). */
  hasDuplicates: boolean;
  /** The server message is in the list (the row no longer depends on the outbox). */
  fromServer: boolean;
  /** D86: the row stands for a whole recording (its parts' rows grouped, src/recording/group). */
  recording?: RecordingView;
}

export const TICK_TEXT: Record<Tick, string> = { clock: '🕓', stored: '✓', processed: '✓✓', seen: '✓✓' };

// ------------------------------------------------------------------ file kinds and labels

export function fileKind(evidenceType: string, mime: string | null): FileKind {
  if (evidenceType === 'photo') return 'image';
  if (evidenceType === 'video') return 'video';
  if (evidenceType === 'audio') return 'audio';
  if (mime?.startsWith('image/')) return 'image';
  if (mime?.startsWith('video/')) return 'video';
  if (mime?.startsWith('audio/')) return 'audio';
  return 'document';
}

const KIND_NAME: Record<FileKind, string> = { image: 'Photo', video: 'Video', audio: 'Audio', document: 'Document' };
export const KIND_ICON: Record<FileKind, string> = { image: '🖼', video: '🎬', audio: '🎤', document: '📄' };

/** "inspection.pdf · 1.2 MB" (name falls back to the kind). */
export function chipLabel(f: Pick<ThreadFile, 'name' | 'sizeBytes'>): string {
  return f.sizeBytes !== null && f.sizeBytes > 0 ? `${f.name} · ${formatBytes(f.sizeBytes)}` : f.name;
}

export const filesCountText = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'}`;

// ------------------------------------------------------------------ grid

export const GRID_MAX_TILES = 6;

export interface GridLayout {
  /** Tiles per row. */
  columns: number;
  /** Indexes of the images shown as tiles. */
  shown: number[];
  /** "+N" on the last tile (images not shown), 0 = none. */
  more: number;
}

/** 1 → one large tile, 2 → 2 across, 3 → 3 across, 4 → 2 × 2, 5–6 → 3 across, more → 6 tiles with "+N" on the 6th. */
export function gridLayout(n: number, max = GRID_MAX_TILES): GridLayout {
  if (n <= 0) return { columns: 0, shown: [], more: 0 };
  const count = Math.min(n, max);
  const columns = count === 1 ? 1 : count === 2 || count === 4 ? 2 : 3;
  const shown = Array.from({ length: count }, (_, i) => i);
  // the last tile is covered by "+N", so it counts as not shown
  const more = n > max ? n - max + 1 : 0;
  return { columns, shown, more };
}

// ------------------------------------------------------------------ outbox files

/** waiting / sending / sent / held for each file of an outbox item; progress while sending. */
export function outboxFileStates(it: Pick<OutboxItem, 'state' | 'files'>): { state: Exclude<FileState, null>; progress: number | null }[] {
  if (it.state === 'held') return it.files.map(() => ({ state: 'held' as const, progress: null }));
  if (!isPending(it as OutboxItem)) return it.files.map(() => ({ state: 'sent' as const, progress: null }));
  let current = it.state === 'uploading';
  return it.files.map((f) => {
    if (f.storage_path) return { state: 'sent' as const, progress: null };
    if (current) {
      current = false; // files go one at a time, in order
      const p = f.size_bytes > 0 ? Math.min(1, f.bytes_sent / f.size_bytes) : 0;
      return { state: 'sending' as const, progress: p };
    }
    return { state: 'waiting' as const, progress: null };
  });
}

function outboxThreadFile(it: OutboxItem, f: OutboxFile, st: { state: Exclude<FileState, null>; progress: number | null }, compressing?: Readonly<Record<string, number>>): ThreadFile {
  const kind = fileKind(f.evidence_type, f.mime_type);
  const copy = (widths: readonly number[]) => {
    for (const w of widths) {
      const c = f.copies?.find((x) => x.width === w);
      if (c) return c.local_path;
    }
    return null;
  };
  return {
    key: f.sha256 || f.id,
    sha256: f.sha256 || null,
    evidenceId: null,
    kind,
    name: f.original_filename ?? KIND_NAME[kind],
    sizeBytes: f.size_bytes,
    mime: f.mime_type,
    // the original is deleted once the message is stored; the copies stay until they are recorded
    local: { original: isPending(it) ? f.local_path : null, w512: copy(THUMB_WIDTHS), w1024: copy(FULL_WIDTHS) },
    copies: [],
    state: st.state,
    progress: st.progress,
    labels: [],
    comments: [],
    processing: null,
    frame: kind === 'video' && f.video?.frame === true,
    durationMs: kind === 'video' ? f.video?.media?.duration_ms || f.recording?.duration_ms || null : kind === 'audio' ? f.recording?.duration_ms || null : null,
    compressing: kind === 'video' && isPending(it) ? compressing?.[f.id] ?? null : null,
    ...(f.recording ? { recording: { id: f.recording.id, part: f.recording.part } } : {}),
    location: locationLine({
      capture_source: f.capture_source, evidence_type: f.evidence_type, latitude: f.gps?.latitude ?? null, longitude: f.gps?.longitude ?? null,
      capture_place: f.capture_place ?? null, capture_time_source: f.capture_time_source ?? null, device_captured_at: f.device_captured_at,
      media_recorded_at: f.video?.media?.recorded_at ?? null,
    }),
  };
}

export function serverThreadFile(f: ServerFile): ThreadFile {
  const kind = fileKind(f.evidence_type, f.mime_type);
  return {
    key: f.sha256 ?? f.id,
    sha256: f.sha256,
    evidenceId: f.id,
    kind,
    name: f.original_filename ?? KIND_NAME[kind],
    sizeBytes: f.size_bytes,
    mime: f.mime_type,
    local: null,
    copies: f.copies,
    state: null,
    progress: null,
    labels: f.labels ?? [],
    comments: f.comments ?? [],
    processing: f.processing,
    // D74: the poster frame is recorded as the video's 512 px copy
    frame: kind === 'video' && f.copies.includes(512),
    durationMs: kind === 'video' && typeof f.duration_ms === 'number' && f.duration_ms > 0
      ? f.duration_ms
      : (kind === 'video' || kind === 'audio') && typeof f.recording_duration_ms === 'number' && f.recording_duration_ms > 0 ? f.recording_duration_ms : null,
    compressing: null,
    ...(f.recording_id && typeof f.recording_part === 'number' ? { recording: { id: f.recording_id, part: f.recording_part } } : {}),
    ...(f.captured_by !== undefined ? { capturedBy: f.captured_by } : {}),
    ...(f.task_id !== undefined ? { taskId: f.task_id } : {}),
    ...(f.capture_source !== undefined ? { captureSource: f.capture_source } : {}),
    ...(f.checklist_item_id !== undefined ? { checklistItemId: f.checklist_item_id } : {}),
    location: f.location ? locationLine(f.location) : null,
  };
}

/** D81: insurer files shared with the operator (Case info), shaped like thread files for the viewer and tiles. */
export function sharedThreadFiles(files: readonly ServerFile[]): ThreadFile[] {
  return files.map(serverThreadFile);
}

/** A server file the phone also knows: the server's data, the phone's local files, the frame / duration of either. */
function bothThreadFile(server: ServerFile, phone: ThreadFile): ThreadFile {
  const s = serverThreadFile(server);
  return { ...s, local: phone.local, frame: s.frame || phone.frame, durationMs: s.durationMs ?? phone.durationMs, location: s.location ?? phone.location };
}

// ------------------------------------------------------------------ video tiles (D74)

/** What a video tile shows: the play glyph always, the duration pill only when known ("1:23"). */
export function videoTile(f: Pick<ThreadFile, 'durationMs'>): { duration: string | null } {
  return { duration: formatDuration(f.durationMs) };
}

/** A file shown in the grid: a photo, or a video whose frame exists. */
export const isTile = (f: Pick<ThreadFile, 'kind' | 'frame'>): boolean => f.kind === 'image' || (f.kind === 'video' && f.frame);

/** The chip's state text: "Compressing 45 %" while a video is compressed on the phone, else null. */
export const chipCompressing = (f: Pick<ThreadFile, 'compressing'>): string | null =>
  f.compressing === null ? null : compressingText(f.compressing);

// ------------------------------------------------------------------ status line (gap 30)

export interface SendContext {
  online: boolean;
  /** The engine paused sending (session trouble). */
  paused: boolean;
  next_retry_at: string | null;
}

export const STATUS = {
  offline: 'Waiting for network',
  noServer: 'No connection to the server — will retry',
  refused: 'Upload refused — will retry',
  session: 'Checking your sign-in — will retry',
  waiting: 'Waiting to send',
  drainText: 'Text messages are not sent after sign-out',
} as const;

export const LABEL = {
  saved: 'Saved on this phone',
  held: 'Waiting for the office',
  sent: 'Sent',
  processed: 'Processed',
  seen: 'Seen by the office',
  duplicate: 'Already sent earlier',
  videoHeld: 'Not sent',
} as const;

function nextTry(nextRetryAt: string | null, now: Date): string {
  if (!nextRetryAt) return '';
  const ms = new Date(nextRetryAt).getTime() - now.getTime();
  if (Number.isNaN(ms) || ms <= 0) return '';
  const min = Math.ceil(ms / 60_000);
  return min <= 1 ? ' · next try within a minute' : ` · next try in ${min} min`;
}

/**
 * Why an item is stuck on the phone; never "failed" (docs/11 Offline experience). null while all is normal
 * (saved and about to go, or sending) and once stored.
 */
export function pendingStatus(it: Pick<OutboxItem, 'state' | 'files' | 'last_error' | 'held_reason'>, ctx: SendContext, now: Date): string | null {
  if (!isPending(it as OutboxItem)) return null;
  if (it.state === 'held' && it.held_reason === 'video') return videoProblem(it) ?? HELD_TEXT;
  if (it.state === 'held') return it.held_reason === 'drain_text' ? STATUS.drainText : HELD_TEXT;
  if (it.state === 'uploading') return null;
  if (!ctx.online) return STATUS.offline;
  if (ctx.paused || it.last_error?.startsWith('auth:')) return STATUS.session;
  const err = it.last_error;
  if (err?.startsWith('transient:')) {
    const code = err.slice('transient:'.length);
    const base = code === 'network' || code === 'upload_cancelled' || code === 'client' ? STATUS.noServer : STATUS.refused;
    return base + nextTry(ctx.next_retry_at, now);
  }
  const later = nextTry(ctx.next_retry_at, now);
  return later ? STATUS.waiting + later : null;
}

/** D74: why a set-aside video cannot be sent (shown as is), or null. */
export function videoProblem(it: Pick<OutboxItem, 'files'>): string | null {
  return it.files.find((f) => f.video?.problem)?.video?.problem ?? null;
}

/**
 * The in-place state text of an own message. `compressing`: progress of a video of this message being compressed
 * on the phone (D74) — "Compressing video 45 %" while the message waits for it.
 */
export function ownLabel(tick: Tick, it: Pick<OutboxItem, 'state' | 'files'> | null, compressing: number | null = null): string {
  if (tick === 'seen') return LABEL.seen;
  if (tick === 'processed') return LABEL.processed;
  if (tick === 'stored') return LABEL.sent;
  if (it?.state === 'held') return it.files.some((f) => f.video?.problem) ? LABEL.videoHeld : LABEL.held;
  if (compressing !== null && it?.state === 'queued') return compressingText(compressing, true);
  if (it?.state === 'uploading') {
    const n = it.files.length;
    if (n === 0) return 'Sending…';
    const done = it.files.filter((f) => f.storage_path).length;
    return `Sending ${Math.min(done + 1, n)} of ${filesCountText(n)}`;
  }
  return LABEL.saved;
}

// ------------------------------------------------------------------ ticks

/**
 * Own messages: 🕓 on the phone, ✓ stored, ✓✓ every file processed (v_evidence_processing = done),
 * blue ✓✓ seen by the office (case_thread_state().staff_last_read_at ≥ message time). Ticks only move forward.
 */
export function serverTick(at: string, files: readonly Pick<ServerFile, 'processing'>[], staffLastReadAt: string | null): Tick {
  if (staffLastReadAt && notBefore(staffLastReadAt, at)) return 'seen';
  if (files.length > 0 && files.every((f) => f.processing === 'done')) return 'processed';
  return 'stored';
}

/** a ≥ b as instants (PostgREST trims fractional seconds, so strings are not compared). */
function notBefore(a: string, b: string): boolean {
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isNaN(x) || Number.isNaN(y) ? a >= b : x >= y;
}

const RANK: Record<Tick, number> = { clock: 0, stored: 1, processed: 2, seen: 3 };
const outboxTick = (it: OutboxItem): Tick => {
  const r = tickRank(it.state);
  return r === 3 ? 'seen' : r === 2 ? 'processed' : r === 1 ? 'stored' : 'clock';
};
const maxTick = (a: Tick, b: Tick): Tick => (RANK[a] >= RANK[b] ? a : b);

// ------------------------------------------------------------------ delivered items (gap 6)

/** A delivered item is forgotten after this long even if its server copy never shows (safety valve). */
export const DELIVERED_KEEP_MS = 7 * 24 * 3_600_000;

export interface Delivery {
  /** Outbox items seen in the last snapshot (the engine mutates them in place). */
  seen: ReadonlyMap<string, OutboxItem>;
  /** client_message_ids that were already stored (message_id set) at the last snapshot. */
  stored: ReadonlySet<string>;
  /** Stored items the engine has dropped whose server message is not fetched yet. */
  delivered: ReadonlyMap<string, OutboxItem>;
  /** Confirmed by a thread fetch while still in the outbox: not kept when the outbox prunes them. */
  confirmed: ReadonlySet<string>;
}

export const emptyDelivery = (): Delivery => ({ seen: new Map(), stored: new Set(), delivered: new Map(), confirmed: new Set() });

/** A thread fetch has the server messages of these items with all their files: stop keeping them. */
export function confirmDelivery(d: Delivery, ids: readonly string[]): Delivery {
  const hit = ids.filter((id) => d.delivered.has(id) || (d.seen.has(id) && !d.confirmed.has(id)));
  if (hit.length === 0) return d;
  const delivered = new Map(d.delivered);
  for (const id of hit) delivered.delete(id);
  return { ...d, delivered, confirmed: new Set([...d.confirmed, ...hit.filter((id) => d.seen.has(id))]) };
}

/** Delivered items restored from the phone's cache after a restart (live outbox items win). */
export function restoreDelivery(d: Delivery, saved: readonly OutboxItem[]): Delivery {
  const delivered = new Map(d.delivered);
  for (const it of saved) {
    if (!d.seen.has(it.client_message_id) && !d.confirmed.has(it.client_message_id) && !delivered.has(it.client_message_id)) {
      delivered.set(it.client_message_id, it);
    }
  }
  return { ...d, delivered };
}

/**
 * App-wide (OutboxProvider, persisted in the read cache): keeps a stored item after the outbox prunes it,
 * until a thread fetch confirms the server message with the same client_message_id (`confirmed`), so the
 * bubble never disappears, also across leaving the thread and restarts. Items removed while still pending
 * (Remove from phone) or replaced by the late-upload split are not kept; anything older than 7 days is dropped.
 */
export function trackDelivery(prev: Delivery, current: readonly OutboxItem[], serverClientIds: ReadonlySet<string>, now?: Date): Delivery {
  const seen = new Map(current.map((i) => [i.client_message_id, i] as const));
  const stored = new Set(current.filter((i) => i.message_id !== null).map((i) => i.client_message_id));
  const splitFrom = new Set(current.map((i) => i.split_from).filter((x): x is string => !!x));
  const delivered = new Map<string, OutboxItem>();
  const keep = (it: OutboxItem) => {
    const id = it.client_message_id;
    if (seen.has(id) || serverClientIds.has(id) || prev.confirmed.has(id) || splitFrom.has(id)) return;
    if (it.message_id === null && tickRank(it.state) === 0) return;
    const at = Date.parse(it.stored_at ?? it.created_at);
    if (now && !Number.isNaN(at) && now.getTime() - at > DELIVERED_KEEP_MS) return;
    delivered.set(id, it);
  };
  for (const it of prev.delivered.values()) keep(it);
  for (const it of prev.seen.values()) keep(it);
  // a confirmation only matters until the outbox prunes the item
  const confirmed = new Set([...prev.confirmed].filter((id) => seen.has(id)));
  return { seen, stored, delivered, confirmed };
}

/** True when an item of this case got stored since the last snapshot: fetch the thread now. */
export function newlyStored(prev: Pick<Delivery, 'stored'>, current: readonly OutboxItem[]): boolean {
  return current.some((i) => i.message_id !== null && !prev.stored.has(i.client_message_id));
}

/** Outbox items to merge: the live ones plus the delivered ones (optionally of one case). */
export const deliveryItems = (d: Delivery, caseId?: string): OutboxItem[] =>
  [...d.seen.values(), ...d.delivered.values()].filter((i) => caseId === undefined || i.case_id === caseId);

/** Rows whose server message is in the list with every file: their delivered entry can go. */
export function confirmedIds(rows: readonly Pick<ThreadRow, 'clientMessageId' | 'messageId' | 'pending' | 'hasDuplicates' | 'fromServer'>[]): string[] {
  return rows.filter((r) => r.fromServer && r.clientMessageId && !r.hasDuplicates).map((r) => r.clientMessageId as string);
}

/**
 * Rows already on screen keep their order (no jumps when an item is handed over from the outbox to the
 * server list); rows new to the screen go where the natural order puts them (after the nearest earlier row).
 * Returns the keys in display order.
 */
export function stableOrder(prevKeys: readonly string[], rows: readonly Pick<ThreadRow, 'key'>[]): string[] {
  const present = new Set(rows.map((r) => r.key));
  const out = prevKeys.filter((k) => present.has(k));
  const placed = new Set(out);
  for (let i = 0; i < rows.length; i++) {
    const k = rows[i]!.key;
    if (placed.has(k)) continue;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const pos = out.indexOf(rows[j]!.key);
      if (pos >= 0) { at = pos + 1; break; }
    }
    out.splice(at, 0, k);
    placed.add(k);
  }
  return out;
}

// ------------------------------------------------------------------ merge

export interface MergeInput {
  server: readonly Msg[];
  files: readonly ServerFile[];
  /** Outbox items of this case plus delivered ones (trackDelivery). */
  outbox: readonly OutboxItem[];
  me: string | null;
  staffLastReadAt: string | null;
  send: SendContext;
  now: Date;
  /** D74: videos being compressed on the phone, by outbox file id (OutboxSnapshot.compressing). */
  compressing?: Readonly<Record<string, number>>;
  /**
   * D80: evidence ids the operator deleted on this phone that the server may not know yet (src/deletes). They and
   * files read with deleted_at leave the thread; a message left with no file and no text is not shown.
   */
  deleted?: ReadonlySet<string>;
}

function split(files: ThreadFile[]): { images: ThreadFile[]; tiles: ThreadFile[]; others: ThreadFile[] } {
  return { images: files.filter((f) => f.kind === 'image'), tiles: files.filter(isTile), others: files.filter((f) => !isTile(f)) };
}

/** Rows oldest first. Items still on the phone (or not fetched yet) come after every server message. */
export function mergeThread(input: MergeInput): ThreadRow[] {
  return mergeThreadWithHidden(input).rows;
}

/**
 * mergeThread plus `hidden`: client_message_ids of own server messages left out because every file was deleted (D80)
 * and they have no text. Their delivered outbox copies can be confirmed like shown rows (confirmedIds).
 */
export function mergeThreadWithHidden(input: MergeInput): { rows: ThreadRow[]; hidden: string[] } {
  // D80: deleted files (read with deleted_at, or deleted on this phone and not sent yet) leave the thread
  const goneIds = new Set<string>(input.deleted ?? []);
  for (const f of input.files) if (f.deleted_at) goneIds.add(f.id);
  // D86: parts the server hides after a crop save (outside every crop) or erased after the cut leave the thread the
  // same way (the recording's row shows its crops instead, src/recording/group)
  for (const f of input.files) if (f.cropped_out_at || f.content_erased_at) goneIds.add(f.id);
  const goneShas = new Set<string>();
  const goneMessages = new Set<string>();
  for (const f of input.files) {
    if (!goneIds.has(f.id)) continue;
    if (f.sha256) goneShas.add(f.sha256);
    goneMessages.add(f.message_id);
  }
  const liveFiles = goneIds.size === 0 ? input.files : input.files.filter((f) => !goneIds.has(f.id));
  const hidden: string[] = [];
  const byMessage = new Map<string, ServerFile[]>();
  for (const f of liveFiles) {
    const l = byMessage.get(f.message_id);
    if (l) l.push(f);
    else byMessage.set(f.message_id, [f]);
  }
  const local = new Map(input.outbox.map((i) => [i.client_message_id, i] as const));
  const matched = new Set<string>();
  const rows: ThreadRow[] = [];

  const bySha = new Map<string, ServerFile>();
  for (const f of liveFiles) if (f.sha256 && !bySha.has(f.sha256)) bySha.set(f.sha256, f);

  const server = [...input.server].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const m of server) {
    const cid = m.client_message_id ?? null;
    const it = cid ? local.get(cid) : undefined;
    if (cid && it) matched.add(cid);
    const mine = input.me !== null && m.sender_id === input.me;
    const withdrawn = m.withdrawn_at !== null;
    const sf = withdrawn ? [] : byMessage.get(m.id) ?? [];
    let files: ThreadFile[];
    let dup = false;
    let hadGone = !withdrawn && goneMessages.has(m.id);
    if (it && !withdrawn) {
      // the phone knows the message: keep its file order (same tiles, same keys) and its local copies
      const own = new Map(sf.map((f) => [f.sha256, f] as const));
      const kept = goneShas.size === 0 ? it.files : it.files.filter((o) => !goneShas.has(o.sha256));
      if (kept.length < it.files.length) hadGone = true;
      files = kept.map((o) => {
        const phone = outboxThreadFile(it, o, { state: 'sent', progress: null });
        const here = own.get(o.sha256);
        if (here) return bothThreadFile(here, phone);
        const earlier = bySha.get(o.sha256);
        if (earlier) {
          // post_thread_message skipped a file the case already holds (rule 6): show it, marked
          dup = true;
          return { ...bothThreadFile(earlier, phone), state: 'duplicate' as const };
        }
        return phone; // server files not fetched yet (old cache)
      });
      const known = new Set(it.files.map((o) => o.sha256));
      for (const f of sf) if (!f.sha256 || !known.has(f.sha256)) files.push(serverThreadFile(f));
    } else {
      files = sf.map(serverThreadFile);
    }
    // D80: every file of the message was deleted and it has no text: not shown
    if (hadGone && files.length === 0 && !(m.body && m.body.trim() !== '')) {
      if (cid) hidden.push(cid);
      continue;
    }
    let tick: Tick | null = null;
    if (mine && !withdrawn && m.kind !== 'system') {
      tick = serverTick(m.created_at, sf, input.staffLastReadAt);
      if (it) tick = maxTick(tick, outboxTick(it));
    }
    rows.push({
      key: cid ?? m.id,
      messageId: m.id,
      clientMessageId: cid,
      mine,
      kind: m.kind,
      text: withdrawn ? null : m.body,
      withdrawn,
      at: m.created_at,
      ...split(files),
      fileCount: files.length,
      tick,
      label: tick ? ownLabel(tick, it ?? null) : null,
      status: null,
      pending: false,
      retry: false,
      hasDuplicates: dup,
      fromServer: true,
    });
  }

  const rest = input.outbox
    .filter((i) => !matched.has(i.client_message_id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const it of rest) {
    const states = outboxFileStates(it);
    const files = it.files.map((f, i) => outboxThreadFile(it, f, states[i] ?? { state: 'waiting', progress: null }, input.compressing));
    const tick = outboxTick(it);
    const status = pendingStatus(it, input.send, input.now);
    const squeezing = files.find((f) => f.compressing !== null)?.compressing ?? null;
    rows.push({
      key: it.client_message_id,
      messageId: it.message_id,
      clientMessageId: it.client_message_id,
      mine: true,
      kind: it.kind,
      text: it.caption,
      withdrawn: false,
      at: it.created_at,
      ...split(files),
      fileCount: files.length,
      tick,
      label: ownLabel(tick, it, squeezing),
      status,
      pending: isPending(it),
      retry: isPending(it) && status !== null && input.send.online && it.held_reason !== 'drain_text' && it.held_reason !== 'video',
      hasDuplicates: false,
      fromServer: false,
    });
  }
  return { rows, hidden };
}

/** Text for a row without files or caption. */
export function rowFallbackText(r: Pick<ThreadRow, 'kind' | 'withdrawn' | 'fileCount'>): string {
  if (r.withdrawn) return 'Message withdrawn';
  if (r.fileCount > 0) return '';
  // a media message always had files; none stored = every one was already on the case
  return r.kind === 'voice' ? 'Voice note' : r.kind === 'media' ? 'Files already sent earlier' : '';
}

/** "3 files · Sent ✓" meta line pieces for a row. */
export function rowMeta(r: Pick<ThreadRow, 'fileCount' | 'tick'> & { label?: string | null }): { count: string | null; label: string | null; tick: string | null; blue: boolean } {
  return {
    count: r.fileCount > 1 ? filesCountText(r.fileCount) : null,
    label: r.label ?? null,
    tick: r.tick ? TICK_TEXT[r.tick] : null,
    blue: r.tick === 'seen',
  };
}

// ------------------------------------------------------------------ unread (gap 9)

export interface ListRowLike { case_id: string; last_message_at: string | null; unread_count: number }

/**
 * The server badge (field_case_list) never counts the operator's own messages; the app marks the thread read
 * (mark_thread_read) whenever it shows it online. Offline, the time of the newest message shown in the
 * thread is kept on the phone: a cached list row whose last message is not newer shows no badge.
 */
export function applyLocalReads<T extends ListRowLike>(rows: readonly T[], reads: Readonly<Record<string, string>>): T[] {
  return rows.map((r) => {
    const read = reads[r.case_id];
    if (!read || r.unread_count === 0) return r;
    if (r.last_message_at === null || notBefore(read, r.last_message_at)) return { ...r, unread_count: 0 };
    return r;
  });
}

/** Newest message time the operator has seen in a thread (server rows only), or null. */
export function readMark(msgs: readonly Pick<Msg, 'created_at'>[]): string | null {
  let max: string | null = null;
  for (const m of msgs) if (max === null || !notBefore(max, m.created_at)) max = m.created_at;
  return max;
}

/** The images of a row for the viewer, in order (index = tile index). */
export const viewerImages = (r: Pick<ThreadRow, 'images'>): ThreadFile[] => r.images;
