import { describe, expect, it } from 'vitest';
import { LABEL_COLUMNS, LABEL_COLUMNS_NO_DETAILS, LABEL_COLUMNS_NO_INTENTION, readLabelsWithFallback } from './labelColumns';
import { labelRowsFromView, labelsByEvidence } from '../thread/info';
import { INTENTION_WORDS, labelIntention } from '../ui-logic/fileInfo';
import { intentionView, INTENTION_LINES } from '../ui-logic/caseScreen';

const err = (m: string) => ({ data: null, error: { message: m } });
const ok = { data: [], error: null };

describe('task intention (D84) on the phone', () => {
  it('reads the verdict columns, and drops them first on a server without them', async () => {
    expect(LABEL_COLUMNS).toContain('intention_answered');
    expect(LABEL_COLUMNS_NO_INTENTION).not.toContain('intention_');
    expect(LABEL_COLUMNS_NO_INTENTION).toContain('details');
    const calls: string[] = [];
    await readLabelsWithFallback(err('column v_field_evidence_labels.intention_note does not exist'), async (c) => {
      calls.push(c);
      return c === LABEL_COLUMNS_NO_INTENTION ? err('column details does not exist') : ok;
    });
    expect(calls).toEqual([LABEL_COLUMNS_NO_INTENTION, LABEL_COLUMNS_NO_DETAILS]);
  });

  it('keeps a valid verdict with its note on the label; an unknown verdict is ignored', () => {
    const rows = labelRowsFromView([
      { evidence_id: 'e1', source: 'llm', description: 'Rear bumper pushed in.', intention_answered: 'partly', intention_note: ' Fits a rear-end hit. ', category_code: 'vehicle_photo', category_name: 'Vehicle photo' },
      { evidence_id: 'e2', source: 'llm', description: 'x', intention_answered: 'maybe', intention_note: 'n', category_code: 'other', category_name: 'Other' },
    ]);
    const by = labelsByEvidence(rows);
    expect(by.get('e1')?.[0]?.intention).toEqual({ answered: 'partly', note: 'Fits a rear-end hit.' });
    expect(by.get('e2')?.[0]?.intention).toBeUndefined();
    expect(labelIntention(by.get('e1') ?? [])).toEqual({ ...INTENTION_WORDS.partly, note: 'Fits a rear-end hit.' });
    expect(labelIntention(by.get('e2') ?? [])).toBeNull();
  });

  it('shows the task intention in 3 lines with "More" only when longer', () => {
    expect(intentionView(null)).toBeNull();
    expect(intentionView('  ')).toBeNull();
    expect(intentionView('Read the chassis no.')).toEqual({ text: 'Read the chassis no.', long: false });
    expect(intentionView('a\nb\nc\nd')?.long).toBe(true);
    expect(intentionView('x'.repeat(200))?.long).toBe(true);
    expect(INTENTION_LINES).toBe(3);
  });
});
