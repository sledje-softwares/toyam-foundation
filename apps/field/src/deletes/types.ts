// Deletes of the operator's own sent files (D80), saved on the phone first and sent by themselves (sibling of the
// comment queue, src/comments). Pure types: no React Native imports.
//
// The file leaves the thread at once (also offline). The server keeps everything (rule 2): delete_own_evidence only
// sets evidence.deleted_at; the office can restore the file. There is no undelete on the phone.

/**
 * queued → sending → done (until a thread fetch shows the file deleted, then dropped);
 * `refused` = the server said no for good (file not found among the operator's files, withdrawn, …): shown once
 * (DeleteRefusals), then dropped, and the file is back in the thread.
 */
export type DeleteState = 'queued' | 'sending' | 'done' | 'refused';

export interface PendingDelete {
  /** Created on the device when Delete was pressed; every retry reuses it (delete_own_evidence is idempotent on it). */
  client_request_id: string;
  case_id: string;
  evidence_id: string;
  /** Device clock: when Delete was pressed ("Deleted 8 Dec, 09:15" while it waits). */
  created_at: string;
  state: DeleteState;
  attempts: number;
  last_attempt_at: string | null;
  /** Internal (`<kind>:<code>`), for logs; never shown as "failed". */
  last_error: string | null;
  /** Server error code of a refusal (P0002, 55000, 42501, …); null otherwise. */
  refused_code: string | null;
  /** Server time of the delete once done (delete_own_evidence's deleted_at). */
  deleted_at: string | null;
  /** Device clock: when the server answered. */
  done_at: string | null;
}

/** The file is out of the thread because of this entry (waiting, being sent, or done but not fetched yet). */
export const hidesFile = (d: Pick<PendingDelete, 'state'>): boolean => d.state !== 'refused';

/** Still only on the phone (lost on sign-out). */
export const isUnsentDelete = (d: Pick<PendingDelete, 'state'>): boolean => d.state === 'queued' || d.state === 'sending';
