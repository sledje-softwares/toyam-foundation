// D80 "Delete this file" (docs/21-images-and-pdfs/B-delete-restore.md, "Field operator"): who sees the action, the
// confirm, the snackbars, and the "Deleted by me" list. Pure: no React Native imports.
import { pendingDeleteIds } from '../deletes/queue';
import { hidesFile, type PendingDelete } from '../deletes/types';
import { serverThreadFile, type ServerFile, type ThreadFile } from '../thread/model';
import { istParts } from './dates';

export const DELETE_ACTION_LABEL = 'Delete this file';
export const DELETED_VIEWER_NOTE = 'You deleted this file. Ask the office if it should come back.';
export const WAITING_TO_SYNC = 'Waiting to sync';
export const DELETED_LIST_TITLE = 'Deleted by me';
export const DELETED_LIST_EMPTY = 'No deleted files';
export const DELETED_LIST_EMPTY_BODY = 'Files you delete from this case show here. The office can put them back.';

/** "photo" / "video" / "voice note" / "document" / "file": the word used in the confirm and the snackbar. */
export function fileTypeWord(f: Pick<ThreadFile, 'kind' | 'mime'>): string {
  if (f.kind === 'image') return 'photo';
  if (f.kind === 'video') return 'video';
  if (f.kind === 'audio') return 'voice note';
  return f.mime ? 'document' : 'file';
}

const cap = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * The Delete row shows only on the operator's own sent files: on the server (evidence id, not an outbox item), sent
 * by the signed-in operator (captured_by). Withdrawn and deleted files are not in the thread at all.
 */
export function canDeleteFile(f: Pick<ThreadFile, 'evidenceId'> & Partial<Pick<ThreadFile, 'capturedBy' | 'state'>>, me: string | null): boolean {
  if (!me || !f.evidenceId) return false;
  if (f.state !== undefined && f.state !== null) return false; // still (or also) on the phone
  return f.capturedBy === me;
}

export interface DeleteConfirmView { title: string; body: string; confirm: string; cancel: string }

export function deleteConfirm(f: Pick<ThreadFile, 'kind' | 'mime'>): DeleteConfirmView {
  return {
    title: 'Delete this ' + fileTypeWord(f) + '?',
    body: 'It will be removed from the case for you and the office. The office keeps a copy and can put it back if needed.',
    confirm: 'Delete',
    cancel: 'Cancel',
  };
}

/** "Photo deleted · the office can restore it"; offline "Photo deleted · will sync when online". */
export function deletedSnack(f: Pick<ThreadFile, 'kind' | 'mime'>, online: boolean): string {
  return cap(fileTypeWord(f)) + ' deleted · ' + (online ? 'the office can restore it' : 'will sync when online');
}

/** The server refused a delete (shown once; the file is back in the thread). */
export function deleteRefusedText(code: string | null): string {
  if (code === '55000') return 'This file was withdrawn, so it could not be deleted.';
  if (code === 'P0002') return 'This file could not be deleted: it is not among the files you sent. It is back in the case.';
  if (code === 'PGRST202' || code === '42883') return 'Deleting files is not available yet. The file is back in the case.';
  return 'The file could not be deleted. It is back in the case.';
}

/** "5 Dec, 14:02" (India time); '' for empty / invalid input. */
export function shortDateTime(v: string | null | undefined): string {
  const p = istParts(v);
  if (!p) return '';
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p.m - 1];
  return p.d + ' ' + mon + ', ' + String(p.hh).padStart(2, '0') + ':' + String(p.mm).padStart(2, '0');
}

export interface DeletedRow {
  key: string;
  evidenceId: string;
  file: ThreadFile;
  /** "Photo · sent 5 Dec, 14:02" */
  title: string;
  /** "Deleted 8 Dec, 09:15" */
  deleted: string;
  /** The delete is still only on the phone. */
  waiting: boolean;
  /** Sort key: when it was deleted. */
  at: string;
}

/**
 * "Deleted by me" of one case: files read with deleted_at (RLS: only the sender reads them) plus files deleted on this
 * phone that the server may not know yet. Newest delete first. A refused delete is not listed (the file is back).
 */
export function deletedList(files: readonly ServerFile[], me: string | null, deletes: readonly PendingDelete[], caseId: string): DeletedRow[] {
  if (!me) return [];
  const local = new Map(deletes.filter((d) => d.case_id === caseId && hidesFile(d)).map((d) => [d.evidence_id, d] as const));
  const rows: DeletedRow[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.id)) continue;
    const d = local.get(f.id);
    if (!f.deleted_at && !d) continue;
    if (f.captured_by !== undefined && f.captured_by !== null && f.captured_by !== me) continue;
    seen.add(f.id);
    const tf = serverThreadFile(f);
    const at = f.deleted_at ?? d?.deleted_at ?? d?.created_at ?? '';
    const sent = shortDateTime(f.created_at);
    rows.push({
      key: f.id,
      evidenceId: f.id,
      file: tf,
      title: cap(fileTypeWord(tf)) + (sent ? ' · sent ' + sent : ''),
      deleted: 'Deleted ' + shortDateTime(at),
      waiting: !f.deleted_at && !!d && (d.state === 'queued' || d.state === 'sending'),
      at,
    });
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at));
}

/** "Deleted by me · 2" at the bottom of the Messages tab; null when nothing was deleted. */
export function deletedRowLabel(count: number): string | null {
  return count > 0 ? DELETED_LIST_TITLE + ' · ' + count : null;
}

/** Evidence ids a fetch read as deleted (the delete queue drops its done copies of these). */
export function serverDeletedIds(files: readonly Pick<ServerFile, 'id' | 'deleted_at'>[]): Set<string> {
  return new Set(files.filter((f) => !!f.deleted_at).map((f) => f.id));
}

/** Evidence ids of this case out of the thread because of the phone's deletes. */
export const phoneDeletedIds = (deletes: readonly PendingDelete[], caseId: string): Set<string> => pendingDeleteIds(deletes, caseId);

/** A delete of this case got done since `prev`: fetch the thread and the checklist soon. Null when none. */
export function newlyDoneDeletes(prev: ReadonlySet<string>, deletes: readonly PendingDelete[], caseId: string): string[] | null {
  const done = deletes.filter((d) => d.case_id === caseId && d.state === 'done').map((d) => d.client_request_id);
  return done.some((id) => !prev.has(id)) ? done : null;
}
