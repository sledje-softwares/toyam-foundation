import { describe, expect, it } from 'vitest';
import type { CaseRow } from '../lib/cases';
import type { OutboxItem } from '../outbox/types';
import type { TaskInfo } from './caseCards';
import {
  caseCard, dueChip, greeting, initials, insurerShortName, itemsForTask, overdueCount, pendingFileCount, progressView, sortCases, summaryLine,
} from './caseList';
import { categoryLabel, outboxSections, sectionsRetryable } from './outboxSections';

const now = new Date(2026, 10, 29, 10, 0, 0);
const row = (id: string, o: Partial<CaseRow> = {}): CaseRow => ({
  case_id: id, case_ref: `INV-${id}`, insurer_name: 'IndusInd General Insurance', claim_type: 'motor', title: null, list: 'open',
  last_message_at: null, last_message_preview: 'Field work assigned to you', unread_count: 0, ...o,
});
const task = (id: string, due: string | null): TaskInfo => ({ case_id: id, title: 'Spot inspection', due_at: due, status: 'pending' });

describe('insurerShortName', () => {
  it('drops generic company words and brackets', () => {
    expect(insurerShortName('IndusInd General Insurance')).toBe('IndusInd');
    expect(insurerShortName('ICICI Lombard General Insurance Company Limited')).toBe('ICICI Lombard');
    expect(insurerShortName('IndusInd General Insurance (formerly Reliance General Insurance)')).toBe('IndusInd');
    expect(insurerShortName('  Bajaj Allianz Ltd. ')).toBe('Bajaj Allianz');
  });
  it('keeps a name that is only generic words, and empty input', () => {
    expect(insurerShortName('General Insurance')).toBe('General Insurance');
    expect(insurerShortName(null)).toBe('');
  });
});

describe('greeting and avatar', () => {
  it('by hour, with the first name', () => {
    expect(greeting(new Date(2026, 0, 1, 8), 'Feroz Khan')).toBe('Good morning, Feroz');
    expect(greeting(new Date(2026, 0, 1, 14), 'Feroz')).toBe('Good afternoon, Feroz');
    expect(greeting(new Date(2026, 0, 1, 19), null)).toBe('Good evening');
  });
  it('initials', () => {
    expect(initials('Feroz Ali Khan')).toBe('FK');
    expect(initials('feroz')).toBe('F');
    expect(initials('')).toBe('?');
  });
});

describe('summary and chips', () => {
  it('summary line', () => {
    expect(summaryLine(2, 1)).toBe('2 cases · 1 overdue');
    expect(summaryLine(1, 0)).toBe('1 case');
  });
  it('due chip', () => {
    expect(dueChip(new Date(2026, 10, 27, 9).toISOString(), now, false)).toEqual({ text: 'Overdue 2 d', tone: 'red' });
    expect(dueChip(new Date(2026, 10, 29, 9).toISOString(), now, false)?.text).toBe('Overdue');
    expect(dueChip(new Date(2026, 10, 29, 18).toISOString(), now, false)).toEqual({ text: 'Due today', tone: 'amber' });
    expect(dueChip(new Date(2026, 10, 30, 18).toISOString(), now, false)?.text).toBe('Due tomorrow');
    expect(dueChip(new Date(2026, 11, 3, 18).toISOString(), now, false)?.text).toBe('Due 3 Dec');
    expect(dueChip(null, now, false)).toBeNull();
    expect(dueChip(null, now, true)).toEqual({ text: 'Done', tone: 'green' });
  });
  it('progress text', () => {
    expect(progressView([])).toBeNull();
    const p = progressView([{ done: true, required: true }, { done: false, required: true }, { done: false, required: false }]);
    expect(p?.text).toBe('1 of 3 · 1 required left');
    expect(progressView([{ done: true, required: true }])?.text).toBe('1 of 1');
  });
});

describe('sorting', () => {
  it('overdue first, then by due date, undated last', () => {
    const rows = [row('a'), row('b'), row('c'), row('d')];
    const tasks = {
      a: task('a', new Date(2026, 11, 5).toISOString()),
      b: task('b', new Date(2026, 10, 20).toISOString()),
      c: task('c', new Date(2026, 11, 1).toISOString()),
    };
    expect(sortCases(rows, tasks, now, false).map((r) => r.case_id)).toEqual(['b', 'c', 'a', 'd']);
    expect(overdueCount(rows, tasks, now)).toBe(1);
  });
  it('completed: newest activity first', () => {
    const rows = [row('a', { last_message_at: '2026-11-01T00:00:00Z' }), row('b', { last_message_at: '2026-11-10T00:00:00Z' })];
    expect(sortCases(rows, {}, now, true).map((r) => r.case_id)).toEqual(['b', 'a']);
  });
});

describe('card', () => {
  it('claim, short insurer, one chip, progress; no message preview', () => {
    const c = caseCard(
      row('a', { unread_count: 2 }), task('a', new Date(2026, 10, 27).toISOString()),
      { claim_no: '3126349032', items: [{ done: true, required: true }, { done: false, required: true }] }, now, false,
    );
    expect(c.title).toBe('INV-a');
    expect(c.facts).toBe('Claim 3126349032 · IndusInd');
    expect(c.chip?.text).toBe('Overdue 2 d');
    expect(c.progress?.text).toBe('1 of 2 · 1 required left');
    expect(c.newMessage).toBe(true);
    expect(JSON.stringify(c)).not.toContain('assigned');
  });
  it('progress counts the card task\'s items only (two tasks with the same checklist are not merged)', () => {
    const items = [
      ...Array.from({ length: 7 }, (_, i) => ({ done: i < 2, required: i < 5, task_id: 'T1' })),
      ...Array.from({ length: 7 }, () => ({ done: false, required: true, task_id: 'T2' })),
    ];
    const c = caseCard(row('a'), { ...task('a', null), task_id: 'T1' }, { claim_no: null, items }, now, false);
    expect(c.progress?.text).toBe('2 of 7 · 3 required left');
    expect(itemsForTask(items, 'T2')).toHaveLength(7);
    // task unknown (offline, no cache): no merged count
    expect(itemsForTask(items, null)).toEqual([]);
    expect(caseCard(row('a'), undefined, { claim_no: null, items }, now, false).progress).toBeNull();
    // older cache rows without task_id still count
    expect(itemsForTask([{ done: true, required: true }], 'T1')).toHaveLength(1);
  });
  it('without extras: insurer only, no progress', () => {
    const c = caseCard(row('a'), undefined, undefined, now, false);
    expect(c.facts).toBe('IndusInd');
    expect(c.progress).toBeNull();
    expect(c.chip).toBeNull();
  });
  it('completed shows Done and nothing else', () => {
    const c = caseCard(row('a', { unread_count: 3 }), task('a', null), { claim_no: '1', items: [{ done: false, required: true }] }, now, true);
    expect(c.chip?.text).toBe('Done');
    expect(c.progress).toBeNull();
    expect(c.newMessage).toBe(false);
    expect(c.taskTitle).toBeNull();
  });
});

const file = (id: string, sent = false) => ({ id, size_bytes: 10, evidence_type: 'photo', mime_type: 'image/jpeg', local_path: `file:///${id}.jpg`, original_filename: null, storage_path: sent ? 'p' : null, copies: [{ width: 1024, local_path: `file:///${id}-v.jpg` }, { width: 512, local_path: `file:///${id}-t.jpg` }] });
const item = (id: string, o: Partial<OutboxItem> = {}, files = [file(id)]) => ({
  client_message_id: id, case_id: 'c1', state: 'queued', attempts: 0, last_error: null, category_code: 'odometer_reading', stored_at: null, files, ...o,
}) as unknown as OutboxItem;

describe('outbox sections', () => {
  const ref = () => 'INV-1';
  it('buckets by state and online', () => {
    const items = [
      item('a', { attempts: 3, last_error: 'transient:network' }),
      item('b'),
      item('c', { state: 'uploading' }),
      item('d', { state: 'stored', stored_at: now.toISOString() }),
      item('e', { state: 'stored', stored_at: '2026-11-01T00:00:00Z' }),
    ];
    const s = outboxSections(items, true, ref, now);
    expect(s.map((x) => x.key)).toEqual(['needs_you', 'waiting', 'sending', 'sent']);
    expect(s[0]!.rows[0]!.chip).toEqual({ text: 'Not sent', tone: 'red' });
    expect(s[0]!.rows[0]!.thumb).toBe('file:///a-t.jpg');
    expect(s[0]!.rows[0]!.title).toBe('Odometer reading');
    expect(s[3]!.collapsed).toBe(true);
    expect(s[3]!.rows).toHaveLength(1);
    expect(sectionsRetryable(s)).toBe(2);
  });
  it('offline: everything waits for signal, no retry', () => {
    const s = outboxSections([item('a', { attempts: 3 }), item('b')], false, ref, now);
    expect(s.map((x) => x.key)).toEqual(['waiting']);
    expect(s[0]!.rows[0]!.chip.text).toBe('No signal');
    expect(sectionsRetryable(s)).toBe(0);
  });
  it('helpers', () => {
    expect(categoryLabel('chassis_number')).toBe('Chassis number');
    expect(categoryLabel(null)).toBeNull();
    expect(pendingFileCount([item('a'), item('b', {}, [file('x'), file('y')])])).toBe(3);
  });
});
