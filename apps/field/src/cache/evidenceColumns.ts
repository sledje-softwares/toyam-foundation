// Column lists and missing-column fallback of the thread's evidence read (pure, tested in evidenceFallback.test.ts).
// D80: deleted_at comes with 20261208200000; before that the read is repeated without it and no file counts as deleted.
export const EVIDENCE_COLUMNS =
  'id, message_id, evidence_type, mime_type, size_bytes, original_filename, sha256, withdrawn_at, task_id, capture_source, checklist_item_id, captured_by, created_at, deleted_at, evidence_derivatives(width)';
export const EVIDENCE_COLUMNS_NO_DELETED =
  'id, message_id, evidence_type, mime_type, size_bytes, original_filename, sha256, withdrawn_at, task_id, capture_source, checklist_item_id, captured_by, created_at, evidence_derivatives(width)';

export type EvidenceRead = { data: unknown; error: { message?: string | null; code?: string | null } | null };

/** True when PostgREST refused the read because evidence.deleted_at does not exist yet. */
export const missingDeletedColumn = (e: EvidenceRead['error']): boolean =>
  !!e && /deleted_at/.test(e.message ?? '');

/** `first` = the read with EVIDENCE_COLUMNS; repeated with EVIDENCE_COLUMNS_NO_DELETED when the column is missing. */
export async function readEvidenceWithFallback(first: EvidenceRead, run: (columns: string) => PromiseLike<EvidenceRead>): Promise<EvidenceRead> {
  return missingDeletedColumn(first.error) ? run(EVIDENCE_COLUMNS_NO_DELETED) : first;
}
