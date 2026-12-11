// D86: what the recording bubble and the crop screen say (pure, tested in recording.test.ts).
import type { RecordingView } from '../recording/group';
import { clock, cropsProblem, keptLine, sameCrops, type Crop } from '../recording/timeline';
import { formatTime24, istParts } from './dates';

/** "Audio recording" / "Video recording". */
export const recordingTitle = (v: Pick<RecordingView, 'kind'>): string => (v.kind === 'video' ? 'Video recording' : 'Audio recording');

/** "7:45 · 8 parts" (one part: just the length). */
export function recordingMeta(v: Pick<RecordingView, 'total_ms' | 'parts'>): string {
  const n = v.parts.length;
  return n > 1 ? `${clock(v.total_ms)} · ${n} parts` : clock(v.total_ms);
}

/** "12/12 14:05" in India time ('' when invalid). */
export function dayMonthTime(iso: string | null | undefined): string {
  const p = istParts(iso ?? null);
  if (!p) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(p.d)}/${pad(p.m)} ${formatTime24(iso)}`;
}

/**
 * The crop line under a cropped recording: when the rest goes, or where the save is. Tones follow the kit: info for
 * normal states, needs for "waiting on the phone", late for a refused save.
 */
export function cropStatusLine(v: Pick<RecordingView, 'save' | 'due_at' | 'job_status' | 'final' | 'cropSource'>, online: boolean): { text: string; tone: 'info' | 'needs' | 'late' } | null {
  if (v.job_status === 'running') return { text: 'Cutting the crops…', tone: 'info' };
  if (v.job_status === 'failed') return { text: 'Crops final · the office is checking them', tone: 'info' };
  const s = v.save;
  if (s && s.state === 'held') return { text: s.held_text ?? 'Not saved: the office server refused these crops.', tone: 'late' };
  if (s && s.state === 'waiting') return { text: 'Crops saved on this phone · they go when all parts are sent', tone: 'needs' };
  if (s && (s.state === 'queued' || s.state === 'sending')) {
    return online ? { text: 'Saving crops…', tone: 'info' } : { text: 'Crops saved on this phone · they go when online', tone: 'needs' };
  }
  if (v.cropSource !== 'none' && v.due_at) return { text: `Rest erased on ${dayMonthTime(v.due_at)}`, tone: 'info' };
  return null;
}

/**
 * Crop is offered on the operator's own recording while its task is open on this phone, before the crops are final,
 * once the phone knows the whole recording (parts 1..n).
 */
export function canCrop(v: Pick<RecordingView, 'task_id' | 'final' | 'parts' | 'complete'>, openTaskIds: ReadonlySet<string>): boolean {
  return !v.final && v.complete && v.parts.length > 0 && v.task_id !== null && openTaskIds.has(v.task_id);
}

/** Evidence ids to delete for "Delete recording" (D80): only once every part is on the server; else null. */
export function deleteRecordingIds(v: Pick<RecordingView, 'parts' | 'final'>): string[] | null {
  if (v.final || v.parts.length === 0 || v.parts.some((p) => !p.evidence_id)) return null;
  const ids = v.parts.filter((p) => !p.hidden).map((p) => p.evidence_id!);
  return ids.length > 0 ? ids : null;
}

export function deleteRecordingConfirm(v: Pick<RecordingView, 'kind' | 'parts'>): { title: string; body: string; confirm: string; cancel: string } {
  const n = v.parts.filter((p) => !p.hidden).length;
  return {
    title: `Delete this ${v.kind === 'video' ? 'video' : 'audio'} recording?`,
    body: `${n === 1 ? 'Its file' : `All ${n} parts`} leave the case for everyone. The office can restore them.`,
    confirm: 'Delete', cancel: 'Keep',
  };
}

// ------------------------------------------------------------------ crop screen

/** The Save button: "Save 2 crops", or why it cannot save (disabled). */
export function saveButton(crops: readonly Crop[], saved: readonly Crop[] | null, total: number, itemIds: ReadonlySet<string> | null): { label: string; enabled: boolean; problem: string | null } {
  if (crops.length === 0) return { label: 'Save crops', enabled: false, problem: null };
  const p = cropsProblem([...crops], total, itemIds);
  if (p) return { label: 'Save crops', enabled: false, problem: p.text };
  if (sameCrops(crops, saved)) return { label: 'Saved', enabled: false, problem: null };
  return { label: `Save ${crops.length} ${crops.length === 1 ? 'crop' : 'crops'}`, enabled: true, problem: null };
}

/** Line above the crop list: "2 crops · 4:10 kept of 7:45", or the empty state. */
export const cropListLine = (crops: readonly Crop[], total: number): string =>
  crops.length === 0 ? 'No crops yet' : keptLine(crops, total);

/** What saving means, said once above Save (it erases content, so it is not a hint the design can drop). */
export const SAVE_NOTE = 'Each crop becomes its own file. The rest of the recording is erased 2 days after you save.';

/** Snackbar after Save. */
export const savedSnack = (online: boolean, waiting: boolean): string =>
  waiting ? 'Crops saved · they go when all parts are sent' : online ? 'Crops saved' : 'Crops saved on this phone · they go when online';

/** "Playing 2:13 / 7:45". */
export const positionText = (posMs: number, totalMs: number): string => `${clock(posMs)} / ${clock(totalMs)}`;

/** Leaving with unsaved changes. */
export const DISCARD_CONFIRM = { title: 'Leave without saving?', body: 'The crops you marked are not saved.', confirm: 'Leave', cancel: 'Stay' } as const;

/** No player in this app build (module missing). */
export const NO_PLAYER_TEXT = 'This app cannot play recordings yet. Ask the office for an update.';
