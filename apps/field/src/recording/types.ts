// D86 crop requests: a crop list saved on the phone first and sent by itself (sibling of the comment / PDF queues).
// Pure types: no React Native imports.
import type { Crop } from './timeline';

/**
 * queued -> sending -> sent (until a thread fetch shows the save, then dropped); `waiting` = some parts of the
 * recording are still on the phone (the server would answer recording_incomplete), sent once they are stored;
 * `held` = refused by the server for good, kept with the reason until the operator removes it or saves again.
 */
export type CropState = 'queued' | 'waiting' | 'sending' | 'sent' | 'held';

export interface PendingCrop {
  /** Created on the device for each save; every retry reuses it (set_recording_crops is idempotent on it). */
  client_crop_id: string;
  case_id: string;
  task_id: string;
  recording_id: string;
  /** The whole list (sorted, as sent). */
  crops: Crop[];
  /** Device clock: when Save was pressed. */
  created_at: string;
  state: CropState;
  attempts: number;
  last_attempt_at: string | null;
  /** Internal (`<kind>:<code>`), for logs. */
  last_error: string | null;
  /** What the operator reads on a held save ("Not saved: the task was already done ..."). */
  held_text: string | null;
  /** Server answer once sent. */
  crop_id: string | null;
  due_at: string | null;
  sent_at: string | null;
}

/** Still only on the phone (lost on sign-out). */
export const isUnsentCrop = (c: Pick<PendingCrop, 'state'>): boolean => c.state !== 'sent';

/** What the server keeps per recording, as the operator reads it (recording_crops latest row + recording_cut_jobs). */
export interface RecordingServerState {
  recording_id: string;
  /** Latest save (null = never cropped). */
  crops: Crop[] | null;
  client_crop_id: string | null;
  saved_at: string | null;
  /** recording_cut_jobs.status; null = no job (never cropped). */
  job_status: 'waiting' | 'queued' | 'running' | 'done' | 'failed' | null;
  /** When the cut + erase is due (latest save + 48 h). */
  due_at: string | null;
}
