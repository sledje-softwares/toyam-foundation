import { describe, expect, it } from 'vitest';
import { EVIDENCE_COLUMNS, EVIDENCE_COLUMNS_NO_DELETED, missingDeletedColumn, readEvidenceWithFallback } from './evidenceColumns';

describe('evidence read fallback (D80)', () => {
  it('reads deleted_at, captured_by and created_at; the fallback drops only deleted_at', () => {
    expect(EVIDENCE_COLUMNS).toContain('deleted_at');
    expect(EVIDENCE_COLUMNS).toContain('captured_by');
    expect(EVIDENCE_COLUMNS_NO_DELETED).not.toContain('deleted_at');
    expect(EVIDENCE_COLUMNS_NO_DELETED).toBe(EVIDENCE_COLUMNS.replace(', deleted_at', ''));
  });

  it('repeats the read without the column only when PostgREST names deleted_at', async () => {
    const calls: string[] = [];
    const run = async (c: string) => { calls.push(c); return { data: [{ id: 'e1' }], error: null }; };
    const ok = { data: [], error: null };
    expect(await readEvidenceWithFallback(ok, run)).toBe(ok);
    const other = { data: null, error: { message: 'permission denied for table evidence' } };
    expect(await readEvidenceWithFallback(other, run)).toBe(other);
    expect(calls).toEqual([]);
    const missing = { data: null, error: { code: '42703', message: 'column evidence.deleted_at does not exist' } };
    expect((await readEvidenceWithFallback(missing, run)).data).toEqual([{ id: 'e1' }]);
    expect(calls).toEqual([EVIDENCE_COLUMNS_NO_DELETED]);
    expect(missingDeletedColumn(null)).toBe(false);
  });
});
