// set_recording_crops for a signed-in operator (JWT; the function's own checks apply, rule 4).
import { classifyPgError, ServerError, type PgErrorLike } from '../outbox/server';
import type { RpcClient } from '../outbox/signedInServer';
import type { Crop } from './timeline';

export interface CropSaveResult {
  crop_id: string;
  due_at: string | null;
  replayed: boolean;
}

export interface CropServer {
  /** Idempotent on client_crop_id. Throws ServerError (see classifyCropError). */
  setCrops(req: { recording_id: string; crops: Crop[]; client_crop_id: string }): Promise<CropSaveResult>;
}

/**
 * set_recording_crops raises P0001 with the code as hint ("code: text" as message). Classes:
 *   wait       recording_incomplete, recording_not_found, crop_outside_recording: the parts may not all be on the
 *              server yet. The queue sends again while parts of the recording are still on the phone, else holds.
 *   rejected   task_closed, case_closed, recording_final, client_crop_id_used, the crop-list codes, not_field,
 *              bad_request: refused for good (held with the reason).
 * Anything else goes through the outbox's classes (session refused -> auth, network / 5xx -> transient).
 */
export const CROP_WAIT_CODES: ReadonlySet<string> = new Set(['recording_incomplete', 'recording_not_found', 'crop_outside_recording']);
const CROP_REJECTED_CODES: ReadonlySet<string> = new Set([
  'task_closed', 'case_closed', 'recording_final', 'client_crop_id_used', 'not_field', 'bad_request',
  'crops_invalid', 'crops_count', 'crops_unsorted', 'crops_overlap', 'crop_too_short', 'crop_too_long', 'crop_name_too_long',
  'crop_item_not_on_task',
]);

/** The coded reason of a P0001 answer: the hint, else the "code: text" prefix of the message. */
export function cropErrorCode(e: PgErrorLike): string | null {
  if (e.code !== 'P0001') return null;
  if (e.hint && /^[a-z_]+$/.test(e.hint)) return e.hint;
  const m = /^([a-z_]+):/.exec(e.message ?? '');
  return m ? m[1]! : null;
}

export function classifyCropError(e: PgErrorLike): ServerError {
  const coded = cropErrorCode(e);
  if (coded && CROP_WAIT_CODES.has(coded)) return new ServerError('rejected', coded, e.message ?? coded);
  if (coded && CROP_REJECTED_CODES.has(coded)) return new ServerError('rejected', coded, e.message ?? coded);
  if (e.code === 'P0001') return new ServerError('rejected', coded ?? 'P0001', e.message ?? 'P0001');
  const c = classifyPgError(e);
  return c.kind === 'window_closed' ? new ServerError('rejected', 'task_closed', c.message) : c;
}

/** What the operator reads on a save the server refused for good. */
export function heldText(code: string, message: string | null): string {
  switch (code) {
    case 'task_closed': return 'Not saved: the task is done, so this recording can no longer be cropped.';
    case 'case_closed': return 'Not saved: the case is closed.';
    case 'recording_final': return 'Not saved: the crops of this recording are already final.';
    case 'recording_incomplete':
    case 'recording_not_found':
    case 'crop_outside_recording':
      return 'Not saved: some parts of this recording did not reach the office.';
    case 'not_field': return 'Not saved: only the operator who recorded it can crop it.';
    default: {
      const text = (message ?? '').replace(/^[a-z_]+:\s*/, '').trim();
      return text ? `Not saved: ${text}` : 'Not saved: the office server refused these crops.';
    }
  }
}

export function cropServer(client: RpcClient): CropServer {
  return {
    async setCrops(req) {
      let res;
      try {
        res = await client.rpc('set_recording_crops', {
          p_recording_id: req.recording_id, p_crops: req.crops, p_client_crop_id: req.client_crop_id,
        });
      } catch (e) {
        throw new ServerError('transient', 'network', e instanceof Error ? e.message : String(e));
      }
      if (res.error) throw classifyCropError({ ...res.error, status: res.status ?? null });
      const d = res.data as { crop_id?: unknown; due_at?: unknown; replayed?: unknown } | null;
      if (!d || typeof d.crop_id !== 'string') throw new ServerError('transient', 'bad_reply');
      return { crop_id: d.crop_id, due_at: typeof d.due_at === 'string' ? d.due_at : null, replayed: d.replayed === true };
    },
  };
}
