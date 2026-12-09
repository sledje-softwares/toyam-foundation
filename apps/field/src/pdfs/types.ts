// D83: a request to make a PDF of sent photos, saved on the phone first and sent by itself (sibling of the comment
// queue). Pure types: no React Native imports.

/** queued -> sending -> sent (server job exists); `held` = refused by the server, kept with a reason until Remove. */
export type PdfRequestState = 'queued' | 'sending' | 'sent' | 'held';
export type PdfHeldReason = 'no_task' | 'rejected';

export interface PendingPdf {
  /** Created on the device; every retry reuses it (request_compiled_pdf is idempotent on it). It also becomes the
   *  client_message_id of the PDF's thread message. */
  client_request_id: string;
  case_id: string;
  task_id: string;
  /** page order */
  evidence_ids: string[];
  title: string;
  checklist_item_id: string | null;
  created_at: string;
  state: PdfRequestState;
  attempts: number;
  last_attempt_at: string | null;
  last_error: string | null;
  held_reason: PdfHeldReason | null;
  /** server job id once sent */
  job_id: string | null;
  sent_at: string | null;
}

/** A compiled_pdf_jobs row as the operator reads it (own rows only, RLS). */
export interface PdfJob {
  id: string;
  client_request_id: string;
  case_id: string;
  title: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'skipped';
  last_error: string | null;
  evidence_id: string | null;
  page_count: number | null;
  created_at: string;
}
