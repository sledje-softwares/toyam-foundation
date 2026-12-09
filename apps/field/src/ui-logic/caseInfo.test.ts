import { describe, expect, it } from 'vitest';
import type { CaseHeader } from '../cache/caseCache';
import type { ThreadFile } from '../thread/model';
import type { TaskDetails } from './caseScreen';
import { caseInfoMenuLabel, caseInfoView, hasTile, openWith, sharedFileInfo, SHARED_NO_COMMENT } from './caseInfo';
import type { FileInfoView } from './fileInfo';

const file = (over: Partial<ThreadFile>): ThreadFile => ({
  key: 'k', sha256: null, evidenceId: 'e1', kind: 'image', name: 'a.jpg', sizeBytes: 100_000, mime: 'image/jpeg', local: null,
  copies: [], state: null, progress: null, labels: [], comments: [], processing: 'done', frame: false, durationMs: null,
  compressing: null, location: null, ...over,
});
const header: CaseHeader = {
  case_ref: 'INV-2026-000009', title: null, insurer_name: 'IGI', claim_no: 'C-1', policy_no: ' ', incident_date: '2026-11-30',
  suspicion_summary: 'Late intimation', intake_values: [{ field_id: 'f', value: 'MH12' }],
  parties: [{ role: 'insured', name: 'Ravi', phone: '9198', address: null }, { role: 'witness', name: '  ', phone: null, address: null }],
};
const task = (id: string, status: string, created_at: string): TaskDetails => ({
  id, title: `T ${id}`, status, created_at, due_at: null, instructions: 'Meet the garage', reason: null, location_text: 'Pune',
});

describe('case info (D81)', () => {
  it('shows only what the operator can read, no intake values, no empty rows', () => {
    const v = caseInfoView(header, [task('a', 'completed', '2026-12-01'), task('b', 'pending', '2026-12-02'), task('c', 'cancelled', '2026-12-03')], []);
    expect(v.facts.map((f) => f.label)).toEqual(['Insurer', 'Claim no.', 'Incident date', 'Referral note']);
    expect(v.facts[2]?.value).toBe('30/11/2026');
    expect(JSON.stringify(v)).not.toContain('MH12');
    expect(v.parties).toEqual([{ key: 'insured:0', role: 'Insured', name: 'Ravi', phone: '9198', address: null }]);
    expect(v.tasks.map((t) => `${t.id}:${t.status}`)).toEqual(['b:To do', 'a:Done']);
    expect(v.tasks[0]?.rows.map((r) => r.label)).toEqual(['Location', 'Instructions']);
  });

  it('puts images with a thumbnail in the grid, PDFs and large images in rows', () => {
    const small = file({ key: '1' });
    const copy = file({ key: '2', sizeBytes: 9_000_000, copies: [512] });
    const big = file({ key: '3', sizeBytes: 9_000_000 });
    const huge = file({ key: '4', sizeBytes: 20_000_000 });
    const pdf = file({ key: '5', kind: 'document', mime: 'application/pdf', name: 'rc.pdf' });
    const v = caseInfoView(null, null, [small, copy, big, huge, pdf]);
    expect(v.tiles.map((f) => f.key)).toEqual(['1', '2']);
    expect(v.rows.map((f) => f.key)).toEqual(['3', '4', '5']);
    expect(hasTile(big)).toBe(false);
    expect([openWith(big), openWith(huge), openWith(pdf), openWith(small)]).toEqual(['viewer', 'link', 'link', 'viewer']);
    expect(v.facts).toEqual([]);
  });

  it('names the menu entry and turns comments off for shared files', () => {
    expect(caseInfoMenuLabel(0)).toBe('Case info');
    expect(caseInfoMenuLabel(1)).toBe('Case info · 1 file from the insurer');
    expect(caseInfoMenuLabel(3)).toBe('Case info · 3 files from the insurer');
    const view = { canComment: true, cannotCommentText: null, comments: [{}], count: 1, description: 'Car' } as unknown as FileInfoView;
    const s = sharedFileInfo(view);
    expect([s.canComment, s.cannotCommentText, s.comments.length, s.count, s.description]).toEqual([false, SHARED_NO_COMMENT, 0, 0, 'Car']);
  });
});
