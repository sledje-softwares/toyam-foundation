// Per-item rows for the Outbox screen: state icon + plain words, never "failed" (docs/11 Offline experience).
import { formatBytes, HELD_TEXT, isPending, type OutboxItem } from '../outbox';
import { relativeTime } from '../lib/time';

export type RowState = 'queued' | 'sending' | 'stuck' | 'held' | 'sent';

export interface OutboxRow {
  messageId: string;
  caseId: string;
  state: RowState;
  icon: string;
  title: string;      // "3 files" / "Note"
  stateText: string;  // "Sending 2 of 3" / "Waiting to send" / ...
  detail: string | null; // stuck reason, held explanation
  size: string;
  canRetry: boolean;
  canRemove: boolean;
  sentOf: number;
  total: number;
  files: { fileId: string; label: string; sent: boolean }[];
}

const STUCK_AFTER_ATTEMPTS = 2;

export function stuckReason(err: string | null, online: boolean): string | null {
  if (!online) return 'No internet. It will send when you are back online.';
  if (!err) return null;
  if (err.startsWith('auth:')) return 'Your session needs a fresh sign-in. Open the app with internet.';
  if (err.startsWith('transient:')) {
    const code = err.slice('transient:'.length);
    return code === 'network' || code === 'upload_cancelled' || code === 'client'
      ? 'Could not reach the server. Trying again soon.'
      : 'The server did not accept it yet. Trying again soon.';
  }
  return 'Trying again soon.';
}

export function outboxRows(items: readonly OutboxItem[], online: boolean): OutboxRow[] {
  const rows: OutboxRow[] = [];
  for (const it of items) {
    if (!isPending(it)) continue;
    const total = it.files.length;
    const sentOf = it.files.filter((f) => f.storage_path).length;
    let state: RowState = 'queued';
    if (it.state === 'held') state = 'held';
    else if (it.state === 'uploading') state = 'sending';
    else if (it.attempts >= STUCK_AFTER_ATTEMPTS || !online) state = it.attempts > 0 || !online ? 'stuck' : 'queued';
    const text: Record<RowState, string> = {
      queued: 'Waiting to send',
      sending: total > 1 ? `Sending ${Math.min(sentOf + 1, total)} of ${total}` : 'Sending…',
      stuck: online ? 'Not sent yet' : 'Waiting for internet',
      held: 'Waiting for the office',
      sent: 'Sent',
    };
    const icon: Record<RowState, string> = { queued: '🕓', sending: '⬆', stuck: '⚠', held: '⏸', sent: '✓' };
    rows.push({
      messageId: it.client_message_id, caseId: it.case_id, state, icon: icon[state],
      title: total === 0 ? 'Message' : total === 1 ? '1 file' : `${total} files`,
      stateText: text[state],
      // D74: a video set aside says why instead of "waiting for the office"
      detail: state === 'held' ? it.files.find((f) => f.video?.problem)?.video?.problem ?? HELD_TEXT : state === 'stuck' ? stuckReason(it.last_error, online) : null,
      size: formatBytes(it.files.reduce((b, f) => b + f.size_bytes, 0)),
      canRetry: online && (state === 'stuck' || state === 'queued'),
      canRemove: total > 0,
      sentOf, total,
      files: it.files.map((f) => ({
        fileId: f.id,
        label: `${f.original_filename ?? f.evidence_type} · ${formatBytes(f.size_bytes)}`,
        sent: !!f.storage_path,
      })),
    });
  }
  return rows;
}

export const lastTryText = (iso: string | null, now: Date): string => (iso ? `Last tried ${relativeTime(iso, now)}` : 'Not tried yet');

/** D43: held files stay on the phone only while the late-upload window of the task is open (72 h). */
export const LATE_WINDOW_NOTE = 'The office closed this task. Files are accepted up to 72 hours after it closes; after that the office can see them but they cannot be added.';

export function removeFileConfirm(label: string) {
  return {
    title: 'Remove from phone?',
    body: `${label} has not been sent to the office. It will be deleted from this phone and cannot be recovered.`,
    confirm: 'Remove', cancel: 'Keep',
  };
}

export function signOutWarning(files: number) {
  return {
    title: `${files} ${files === 1 ? 'file is' : 'files are'} not sent yet`,
    body: 'Signing out would delete them from this phone. Open the Outbox and let them send first. If the office removes your access, the app still tries to send them for up to 7 days.',
  };
}
