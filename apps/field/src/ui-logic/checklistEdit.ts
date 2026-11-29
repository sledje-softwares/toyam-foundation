// Operator-added checklist items (D57). Both calls need a connection and are never queued, like "Mark task done".
// add_field_checklist_item(p_task_id, p_description, p_client_item_id) is idempotent on the client id, so a retry
// after a lost answer reuses the same id. remove_field_checklist_item(p_item_id) refuses items that have files.
import type { ChecklistRow } from './offline';
import type { RpcErrorLike } from './taskDone';

export const ITEM_MIN = 3;
export const ITEM_MAX = 200;

export const ADD_OFFLINE_TITLE = 'Needs a connection';
export const ADD_OFFLINE_TEXT = 'Connect to the internet to add an item.';
export const REMOVE_OFFLINE_TEXT = 'Connect to the internet to remove an item.';

/** Trimmed text, or the reason it cannot be sent yet (null = fine). */
export function itemTextProblem(raw: string): string | null {
  const n = raw.trim().length;
  if (n < ITEM_MIN) return `Write at least ${ITEM_MIN} characters.`;
  if (n > ITEM_MAX) return `Keep it under ${ITEM_MAX} characters (now ${n}).`;
  return null;
}

export interface AddAttempt { text: string; id: string }

/**
 * The client item id of this attempt: the same id while the (trimmed) text is unchanged, so a retry after a lost
 * answer is the same request; a new id when the text changed or the last attempt was accepted (prev = null).
 */
export function addAttempt(prev: AddAttempt | null, text: string, newId: () => string): AddAttempt {
  const t = text.trim();
  return prev && prev.text === t ? prev : { text: t, id: newId() };
}

/** Rows added by this operator that can still be removed: no files, no tick, task still open. */
export function canRemoveItem(row: ChecklistRow, me: string | null, openTaskIds: ReadonlySet<string> | null): boolean {
  if (!me || row.origin !== 'field' || row.added_by !== me) return false;
  if (row.evidence_count > 0 || row.status !== 'pending') return false;
  return !openTaskIds || !row.task_id || openTaskIds.has(row.task_id);
}

export function isAddedByYou(row: ChecklistRow, me: string | null): boolean {
  return !!me && row.origin === 'field' && row.added_by === me;
}

export type EditOutcome =
  | { kind: 'ok' }
  | { kind: 'error'; title: string; text: string };

function failure(error: RpcErrorLike, title: string, generic: string): EditOutcome {
  const msg = error.message ?? '';
  if (!error.code || /network|fetch|timed? ?out|abort/i.test(msg)) {
    return { kind: 'error', title: 'Not sent', text: 'Could not reach the office. Nothing was changed. Try again when you have a good connection.' };
  }
  // messages written for people by the RPCs are shown as given
  if (['42501', '22023', 'P0002', 'P0001', '23514'].includes(error.code) && msg) return { kind: 'error', title, text: msg };
  return { kind: 'error', title, text: generic };
}

export function addItemOutcome(error: RpcErrorLike | null): EditOutcome {
  return error ? failure(error, 'Item not added', 'Something went wrong. Try again in a moment.') : { kind: 'ok' };
}

/** A removal answered "not found" (already gone) counts as removed. */
export function removeItemOutcome(error: RpcErrorLike | null): EditOutcome {
  if (!error || error.code === 'P0002') return { kind: 'ok' };
  return failure(error, 'Item not removed', 'Something went wrong. Try again in a moment.');
}

export const REMOVE_CONFIRM = {
  title: 'Remove this item?',
  body: 'It will disappear from the checklist for you and the office.',
  confirm: 'Remove',
  cancel: 'Keep',
};

/** Open tasks of this operator on the case that can take a new item (oldest first). */
export function addTargets(tasks: readonly { id: string; title: string; status: string; created_at: string }[] | null | undefined) {
  return (tasks ?? [])
    .filter((t) => t.status === 'pending' || t.status === 'in_progress')
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}
