import { describe, expect, it } from 'vitest';
import { LABEL_COLUMNS, LABEL_COLUMNS_NO_DETAILS, LABEL_COLUMNS_NO_TRANSLATION, readLabelsWithFallback } from './labelColumns';

const err = (m: string) => ({ data: null, error: { message: m } });
const ok = { data: [{ evidence_id: 'e' }], error: null };

describe('label read fallback (D78 / D75)', () => {
  it('select lists', () => {
    expect(LABEL_COLUMNS).toContain('details');
    expect(LABEL_COLUMNS_NO_DETAILS).not.toContain('details');
    expect(LABEL_COLUMNS_NO_DETAILS).toContain('transcript_en');
    expect(LABEL_COLUMNS_NO_TRANSLATION).not.toMatch(/details|transcript_en/);
  });
  it('no error: no retry', async () => {
    const calls: string[] = [];
    expect(await readLabelsWithFallback(ok, async (c) => { calls.push(c); return ok; })).toBe(ok);
    expect(calls).toEqual([]);
  });
  it('missing details: retries without details first', async () => {
    const calls: string[] = [];
    const r = await readLabelsWithFallback(err('column v_field_evidence_labels.details does not exist'), async (c) => { calls.push(c); return ok; });
    expect(calls).toEqual([LABEL_COLUMNS_NO_DETAILS]);
    expect(r).toBe(ok);
  });
  it('then without transcript_en when that is missing too', async () => {
    const calls: string[] = [];
    const r = await readLabelsWithFallback(err('column details does not exist'), async (c) => {
      calls.push(c);
      return c === LABEL_COLUMNS_NO_DETAILS ? err('column transcript_en does not exist') : ok;
    });
    expect(calls).toEqual([LABEL_COLUMNS_NO_DETAILS, LABEL_COLUMNS_NO_TRANSLATION]);
    expect(r).toBe(ok);
  });
  it('old server (transcript_en reported first): straight to the plain list; other errors untouched', async () => {
    const calls: string[] = [];
    await readLabelsWithFallback(err('column transcript_en does not exist'), async (c) => { calls.push(c); return ok; });
    expect(calls).toEqual([LABEL_COLUMNS_NO_TRANSLATION]);
    const e = err('permission denied');
    expect(await readLabelsWithFallback(e, async () => ok)).toBe(e);
  });
});
