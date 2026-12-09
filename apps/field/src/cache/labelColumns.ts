// Column lists and missing-column fallback of the field label read (pure, tested in labelFallback.test.ts).
export const LABEL_COLUMNS = 'evidence_id, source, description, transcript, transcript_en, details, intention_note, intention_answered, category_code, category_name';
// D84: before the intention columns are deployed
export const LABEL_COLUMNS_NO_INTENTION = 'evidence_id, source, description, transcript, transcript_en, details, category_code, category_name';
// D78: before the `details` column is deployed
export const LABEL_COLUMNS_NO_DETAILS = 'evidence_id, source, description, transcript, transcript_en, category_code, category_name';
export const LABEL_COLUMNS_NO_TRANSLATION = 'evidence_id, source, description, transcript, category_code, category_name';

export type LabelRead = { data: unknown; error: { message?: string | null } | null };

/**
 * Label read with the missing-column fallback: all columns, then without the intention answer (D84), then without `details` (D78), then without
 * `transcript_en` (D75, which also drops `details`). `first` is the result of the read with LABEL_COLUMNS.
 */
export async function readLabelsWithFallback(first: LabelRead, run: (columns: string) => PromiseLike<LabelRead>): Promise<LabelRead> {
  let r = first;
  if (r.error && /intention_/.test(r.error.message ?? '')) r = await run(LABEL_COLUMNS_NO_INTENTION);
  if (r.error && /details/.test(r.error.message ?? '') && !/transcript_en/.test(r.error.message ?? '')) r = await run(LABEL_COLUMNS_NO_DETAILS);
  if (r.error && /transcript_en|details/.test(r.error.message ?? '')) r = await run(LABEL_COLUMNS_NO_TRANSLATION);
  return r;
}

