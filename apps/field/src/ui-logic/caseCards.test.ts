import { describe, expect, it } from 'vitest';
import type { OutboxItem } from '../outbox/types';
import type { CaseRow } from '../lib/cases';
import { caseCardView, emptyListView, taskByCase, waitingByCase } from './caseCards';

const row: CaseRow = { case_id: 'c1', case_ref: 'INV-1', insurer_name: 'ICICI', claim_type: 'motor', title: 'Garage visit', list: 'open', last_message_at: null, last_message_preview: null, unread_count: 2 };
const now = new Date('2026-11-29T10:00:00Z');

describe('case cards', () => {
  it('shows the due date as dd/mm/yyyy', () => expect(caseCardView(row, { case_id: 'c1', title: 'T', due_at: '2026-12-05T10:00:00Z', status: 'pending' }, 0, now, false).dueText).toBe('Due 05/12/2026'));
  it('picks the latest open task (current task), ignores closed', () => {
    const m = taskByCase([
      { case_id: 'c1', title: 'Re-investigation', due_at: '2026-12-02T00:00:00Z', status: 'pending', created_at: '2026-11-26T00:00:00Z' },
      { case_id: 'c1', title: 'Initial', due_at: '2026-12-01T00:00:00Z', status: 'in_progress', created_at: '2026-11-15T00:00:00Z' },
      { case_id: 'c1', title: 'Z', due_at: '2026-11-01T00:00:00Z', status: 'completed', created_at: '2026-11-27T00:00:00Z' },
    ]);
    expect(m.c1?.title).toBe('Re-investigation');
  });
  it('overdue badge and waiting count', () => {
    const v = caseCardView(row, { case_id: 'c1', title: 'Visit', due_at: '2026-11-28T00:00:00Z', status: 'pending' }, 3, now, false);
    expect(v.overdue).toBe(true);
    expect(v.dueText).toBe('Overdue · was due 28/11/2026');
    expect(v.waitingText).toBe('3 files waiting to send');
    expect(v.a11y).toContain('2 unread');
  });
  it('completed cards show no due date', () => {
    const v = caseCardView({ ...row, list: 'completed' }, { case_id: 'c1', title: 'Visit', due_at: '2026-11-01T00:00:00Z', status: 'pending' }, 0, now, true);
    expect(v.dueText).toBeNull();
    expect(v.overdue).toBe(false);
  });
  it('counts waiting files per case', () => {
    const it = (c: string, n: number, state: OutboxItem['state']) => ({ case_id: c, state, files: Array.from({ length: n }) } as unknown as OutboxItem);
    expect(waitingByCase([it('a', 2, 'queued'), it('a', 1, 'held'), it('b', 3, 'stored')])).toEqual({ a: 3 });
  });
  it('empty states offer a next action', () => {
    expect(emptyListView('open', 2).action).toBe('See completed cases');
    expect(emptyListView('open', 0).action).toBeNull();
  });
});
