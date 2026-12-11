// D86: one thread bubble per recording (pure, tested in group.test.ts).
//
// Each recorded part is its own message (one file) on the server and in the outbox. The thread shows them as ONE row
// per recording, at the place of its first part:
//   - while parts are on the phone: "Sending 3 of 8 parts" with the usual status / Retry;
//   - uncropped: play the parts in sequence;
//   - cropped (a save on the phone or on the server): the crops as items (name, length), "Rest erased on dd/mm hh:mm";
//   - final (cut job done / cut files exist): the row goes away; the cut files (capture_source recording_cut) are
//     normal files of their own message, so nothing is shown twice.
// Parts the server hides (cropped out, erased) and parts deleted by the operator (D80) never show as files; the
// timeline still counts every part the phone knows, because crops are positions on the whole recording.
import type { OutboxItem } from '../outbox/types';
import { isPending } from '../outbox/types';
import type { FileState, ServerFile, ThreadFile, ThreadRow, Tick } from '../thread/model';
import { partKey } from './retained';
import { parseCrops, partsComplete, placeParts, totalMs, type Crop } from './timeline';
import type { PendingCrop, RecordingServerState } from './types';

export interface RecordingPartView {
  part: number;
  duration_ms: number;
  start_ms: number;
  /** Server evidence id once stored. */
  evidence_id: string | null;
  /** A playable file on the phone (outbox sandbox while pending, else the retained copy), or null. */
  local: string | null;
  /** Still on the phone (not stored yet). */
  onPhone: boolean;
  /** The server hides this part (outside every crop of the latest save, or erased). */
  hidden: boolean;
  /** Poster frame source for a video part (the part's thread file), when known. */
  file: ThreadFile | null;
}

export type CropSource = 'none' | 'phone' | 'server';

export interface RecordingView {
  id: string;
  case_id: string | null;
  task_id: string | null;
  kind: 'audio' | 'video';
  /** The recording's checklist item (default for its crops). */
  checklist_item_id: string | null;
  /** Every known part in timeline order (erased parts are left out: nothing to play). */
  parts: RecordingPartView[];
  total_ms: number;
  /** Parts are exactly 1..n on this phone's view. */
  complete: boolean;
  /** Parts not stored yet / all parts known. */
  sending: { stored: number; total: number } | null;
  /** The crop list shown: the newest save on the phone, else the server's latest; null = not cropped. */
  crops: Crop[] | null;
  cropSource: CropSource;
  /** The newest save still on the phone (waiting, sending, held) or sent and not yet read back. */
  save: PendingCrop | null;
  job_status: RecordingServerState['job_status'];
  /** Cut + erase due (latest save + 48 h). */
  due_at: string | null;
  /** Crops are final: the cut job is running or ran, or cut files exist (no more cropping). */
  final: boolean;
  /** The cut files replace the recording (job done or cut files exist): its row leaves the thread. */
  replaced: boolean;
}

export interface BuildInput {
  files: readonly ServerFile[];
  outbox: readonly OutboxItem[];
  states: readonly RecordingServerState[];
  saves: readonly PendingCrop[];
  /** Retained parts' files by partKey. */
  retained: ReadonlyMap<string, string>;
  /** D80: evidence ids deleted on this phone or read as deleted. */
  deleted?: ReadonlySet<string>;
  /** Part files as the thread shows them (for poster frames), by "<recording_id>:<part>". */
  threadFiles?: ReadonlyMap<string, ThreadFile>;
}

/** Every recording of the case the phone knows, by id. */
export function buildRecordings(input: BuildInput): Map<string, RecordingView> {
  type Acc = {
    case_id: string | null; task_id: string | null; kind: 'audio' | 'video'; item: string | null;
    parts: Map<number, Omit<RecordingPartView, 'start_ms'>>; cut: boolean;
  };
  const acc = new Map<string, Acc>();
  const get = (id: string, init: Omit<Acc, 'parts' | 'cut'>): Acc => {
    let a = acc.get(id);
    if (!a) {
      a = { ...init, parts: new Map(), cut: false };
      acc.set(id, a);
    }
    return a;
  };
  for (const f of input.files) {
    const rid = f.recording_id;
    if (!rid || typeof f.recording_part !== 'number') continue;
    const a = get(rid, {
      case_id: null, task_id: f.task_id ?? null, kind: f.evidence_type === 'video' ? 'video' : 'audio', item: f.checklist_item_id ?? null,
    });
    if (f.capture_source === 'recording_cut') {
      a.cut = true;
      continue;
    }
    if (f.content_erased_at) continue;
    a.parts.set(f.recording_part, {
      part: f.recording_part,
      duration_ms: Math.max(1, Number(f.recording_duration_ms ?? f.duration_ms ?? 0) || 1),
      evidence_id: f.id, local: input.retained.get(partKey(rid, f.recording_part)) ?? null, onPhone: false,
      hidden: !!f.cropped_out_at || !!f.deleted_at || (input.deleted?.has(f.id) ?? false),
      file: input.threadFiles?.get(partKey(rid, f.recording_part)) ?? null,
    });
  }
  for (const it of input.outbox) {
    for (const f of it.files) {
      const r = f.recording;
      if (!r) continue;
      const a = get(r.id, { case_id: it.case_id, task_id: it.task_id, kind: f.evidence_type === 'video' ? 'video' : 'audio', item: f.checklist_item_id });
      a.case_id = it.case_id;
      const pending = isPending(it);
      const known = a.parts.get(r.part);
      if (known) {
        // the server row wins; the phone still has the file while it is pending
        if (pending && !known.local) known.local = f.local_path;
        continue;
      }
      a.parts.set(r.part, {
        part: r.part, duration_ms: Math.max(1, r.duration_ms), evidence_id: null,
        local: pending ? f.local_path : input.retained.get(partKey(r.id, r.part)) ?? null,
        onPhone: pending, hidden: false, file: input.threadFiles?.get(partKey(r.id, r.part)) ?? null,
      });
    }
  }
  const states = new Map(input.states.map((s) => [s.recording_id, s] as const));
  // newest save per recording that the server list does not show yet
  const saves = new Map<string, PendingCrop>();
  for (const p of input.saves) {
    const cur = saves.get(p.recording_id);
    if (!cur || p.created_at > cur.created_at) saves.set(p.recording_id, p);
  }
  const out = new Map<string, RecordingView>();
  for (const [id, a] of acc) {
    const placed = placeParts([...a.parts.values()]);
    const st = states.get(id) ?? null;
    let save = saves.get(id) ?? null;
    if (save && st?.client_crop_id === save.client_crop_id) save = null; // read back: the server list is the same
    const phoneCrops = save && save.state !== 'held' ? save.crops : null;
    const serverCrops = st?.crops ?? null;
    const stored = placed.filter((p) => !p.onPhone).length;
    const replaced = a.cut || st?.job_status === 'done';
    const final = replaced || st?.job_status === 'running';
    out.set(id, {
      id, case_id: a.case_id, task_id: a.task_id, kind: a.kind, checklist_item_id: a.item,
      parts: placed, total_ms: totalMs(placed), complete: partsComplete(placed),
      sending: stored < placed.length ? { stored, total: placed.length } : null,
      crops: phoneCrops ?? serverCrops,
      cropSource: phoneCrops ? 'phone' : serverCrops ? 'server' : 'none',
      save, job_status: st?.job_status ?? null, due_at: st?.due_at ?? save?.due_at ?? null, final, replaced,
    });
  }
  return out;
}

/** recording_crops (latest per recording first) + recording_cut_jobs rows as read -> RecordingServerState. */
export function serverStates(
  crops: readonly { recording_id: string; crops: unknown; client_crop_id: string | null; created_at: string | null; seq?: number | null }[],
  jobs: readonly { recording_id: string; status: string | null; due_at: string | null }[],
): RecordingServerState[] {
  const latest = new Map<string, (typeof crops)[number]>();
  for (const c of crops) {
    const cur = latest.get(c.recording_id);
    if (!cur || (c.seq ?? 0) > (cur.seq ?? 0)) latest.set(c.recording_id, c);
  }
  const jobBy = new Map(jobs.map((j) => [j.recording_id, j] as const));
  const ids = new Set([...latest.keys(), ...jobBy.keys()]);
  const STATUS = ['waiting', 'queued', 'running', 'done', 'failed'] as const;
  return [...ids].map((id) => {
    const c = latest.get(id);
    const j = jobBy.get(id);
    const status = (STATUS as readonly string[]).includes(j?.status ?? '') ? (j!.status as RecordingServerState['job_status']) : null;
    return {
      recording_id: id, crops: c ? parseCrops(c.crops) : null, client_crop_id: c?.client_crop_id ?? null, saved_at: c?.created_at ?? null,
      job_status: status, due_at: j?.due_at ?? null,
    };
  });
}

/** Recordings whose kept parts can go (final, or every part erased): for RetainedRecordings.sweep. */
export function finalRecordingIds(views: ReadonlyMap<string, RecordingView>, states: readonly RecordingServerState[]): Set<string> {
  const out = new Set<string>();
  for (const v of views.values()) if (v.replaced) out.add(v.id);
  for (const s of states) if (s.job_status === 'done') out.add(s.recording_id);
  return out;
}

/** "<recording_id>:<part>" of a thread file that is a recorded part (not a cut file), else null. */
export const partFileKey = (f: Pick<ThreadFile, 'recording' | 'captureSource'>): string | null =>
  f.recording && f.captureSource !== 'recording_cut' ? partKey(f.recording.id, f.recording.part) : null;

const RANK: Record<Tick, number> = { clock: 0, stored: 1, processed: 2, seen: 3 };

/** A row made only of recorded parts of one recording: its id, else null. */
function partRowRecording(r: ThreadRow): string | null {
  const files = [...r.tiles, ...r.others];
  if (files.length === 0 || r.withdrawn) return null;
  let id: string | null = null;
  for (const f of files) {
    if (!f.recording || f.captureSource === 'recording_cut') return null;
    if (id !== null && f.recording.id !== id) return null;
    id = f.recording.id;
  }
  return id;
}

/**
 * Collapse the part rows of each recording into one row (`recording` set, key `rec:<id>`), at the first part's place.
 * Rows of recordings the cut files replaced are dropped (the cut files show as normal rows). `views` from buildRecordings.
 */
export function groupRecordingRows(rows: readonly ThreadRow[], views: ReadonlyMap<string, RecordingView>): ThreadRow[] {
  const groups = new Map<string, ThreadRow[]>();
  for (const r of rows) {
    const id = partRowRecording(r);
    if (!id || !views.has(id)) continue;
    const l = groups.get(id);
    if (l) l.push(r);
    else groups.set(id, [r]);
  }
  if (groups.size === 0) return [...rows];
  const out: ThreadRow[] = [];
  const placed = new Set<string>();
  for (const r of rows) {
    const id = partRowRecording(r);
    const list = id ? groups.get(id) : undefined;
    if (!id || !list) {
      out.push(r);
      continue;
    }
    if (placed.has(id)) continue;
    placed.add(id);
    const view = views.get(id)!;
    if (view.replaced) continue;
    out.push(recordingRow(id, list, view));
  }
  return out;
}

function recordingRow(id: string, list: readonly ThreadRow[], view: RecordingView): ThreadRow {
  const first = list[0]!;
  const files = list.flatMap((r) => [...r.tiles, ...r.others]);
  const ticks = list.map((r) => r.tick).filter((t): t is Tick => t !== null);
  const tick = ticks.length > 0 ? ticks.reduce((m, t) => (RANK[t] < RANK[m] ? t : m)) : null;
  const stuck = list.find((r) => r.status !== null) ?? null;
  return {
    ...first,
    key: `rec:${id}`,
    clientMessageId: null,
    images: [],
    tiles: [],
    others: files,
    fileCount: files.length,
    tick,
    label: view.sending ? sendingPartsText(view.sending) : first.mine && tick ? list[list.length - 1]!.label ?? first.label : null,
    status: stuck?.status ?? null,
    pending: false,
    retry: list.some((r) => r.retry),
    hasDuplicates: false,
    fromServer: list.every((r) => r.fromServer),
    recording: view,
  };
}

/** "Sending 3 of 8 parts" (parts already stored / all parts known). */
export function sendingPartsText(s: { stored: number; total: number }): string {
  return `Sending ${Math.min(s.total, s.stored + 1)} of ${s.total} ${s.total === 1 ? 'part' : 'parts'}`;
}

/** Per-part state for the bubble's thin bar (stored / sending / waiting), in timeline order. */
export function partStates(view: RecordingView, files: readonly ThreadFile[]): FileState[] {
  const byKey = new Map(files.map((f) => [partFileKey(f), f.state] as const));
  return view.parts.map((p) => (p.onPhone ? byKey.get(partKey(view.id, p.part)) ?? 'waiting' : null));
}
