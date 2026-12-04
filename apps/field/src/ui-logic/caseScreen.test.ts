import { describe, expect, it } from 'vitest';
import {
  anyChecking, captureLine, currentTask, defaultTab, doneIsPrimary, doneThumbs, dueChip, groupChecklist,
  isOpenTask, itemsLeftNotice, openTasksInOrder, rowsForTask, stepTask, switchDots, TabMemory, taskFacts, taskSwitch, unreadCount,
  type TaskLeft,
} from './caseScreen';
import type { ChecklistRow, TickState } from './offline';

const file = (sha256: string, extra: { evidence_type?: string; checklist_item_id?: string | null } = {}) => ({
  sha256, evidence_type: extra.evidence_type ?? 'photo', checklist_item_id: extra.checklist_item_id ?? null,
});
const item = (state: 'queued' | 'uploading' | 'stored' | 'processed' | 'held', category: string | null, files: ReturnType<typeof file>[]) => ({
  case_id: 'c1', category_code: category, state, message_id: state === 'queued' || state === 'uploading' || state === 'held' ? null : 'm1', files,
});
const server = (key: string, codes: string[], kind: 'image' | 'document' = 'image') => ({
  key, sha256: key, kind, state: null, labels: codes.map((code) => ({ code, name: code, source: 'operator', description: null })),
});
const row = (id: string, required: boolean, category: string | null = null, extra: Partial<ChecklistRow> = {}): ChecklistRow => ({
  checklist_item_id: id, description: id, category_code: category, status: 'pending', evidence_count: 0, is_mandatory: required, ...extra,
});

describe('default tab', () => {
  it('checklist while required items are left, messages otherwise', () => {
    expect(defaultTab(2, null)).toBe('checklist');
    expect(defaultTab(0, null)).toBe('messages');
  });
  it('the choice made earlier in the session wins', () => {
    expect(defaultTab(2, 'messages')).toBe('messages');
    expect(defaultTab(0, 'checklist')).toBe('checklist');
  });
  it('memory is per case', () => {
    const m = new TabMemory();
    m.set('a', 'messages');
    expect(m.get('a')).toBe('messages');
    expect(m.get('b')).toBeNull();
    m.clear();
    expect(m.get('a')).toBeNull();
  });
});

describe('unread dot', () => {
  const msgs = [
    { sender_id: 'office', created_at: '2026-11-29T10:00:00Z' },
    { sender_id: 'me', created_at: '2026-11-29T11:00:00Z' },
    { sender_id: null, created_at: '2026-11-29T11:30:00Z' },
    { sender_id: 'office', created_at: '2026-11-29T12:00:00Z' },
  ];
  it('office messages after the read mark; own and system messages do not count', () => {
    expect(unreadCount(msgs, 'me', '2026-11-29T10:30:00Z')).toBe(1);
    expect(unreadCount(msgs, 'me', '2026-11-29T09:00:00Z')).toBe(2);
    expect(unreadCount(msgs, 'me', '2026-11-29T12:00:00Z')).toBe(0);
  });
  it('no read mark on this phone: the case list count', () => {
    expect(unreadCount(msgs, 'me', null, 3)).toBe(3);
    expect(unreadCount(msgs, 'me', null)).toBe(0);
  });
});

describe('task card', () => {
  const now = new Date('2026-11-29T06:00:00Z'); // 11:30 India time
  it('due chip', () => {
    expect(dueChip(null, now)).toBeNull();
    expect(dueChip('2026-12-03T12:00:00Z', now)).toEqual({ text: 'Due 03/12/2026', tone: 'info' });
    expect(dueChip('2026-11-29T15:00:00Z', now)).toEqual({ text: 'Due today', tone: 'needs' });
    expect(dueChip('2026-11-29T04:00:00Z', now)).toEqual({ text: 'Due today', tone: 'late' });
    expect(dueChip('2026-11-27T04:00:00Z', now)).toEqual({ text: 'Overdue 2 d', tone: 'late' });
  });
  it('facts: only filled fields, header facts are not repeated', () => {
    expect(taskFacts({ instructions: ' Meet the garage owner ', reason: '', location_text: 'Pune' }, 'IndusInd')).toEqual([
      { label: 'Insurer', value: 'IndusInd' },
      { label: 'Location', value: 'Pune' },
      { label: 'Instructions', value: 'Meet the garage owner' },
    ]);
    expect(taskFacts(null, null)).toEqual([]);
  });
  it('current task: the latest open task, else the newest task (done)', () => {
    const t = (id: string, created: string, status: string) => ({ id, due_at: null, created_at: created, status });
    expect(currentTask([t('a', '1', 'completed'), t('b', '3', 'completed'), t('c', '2', 'cancelled')])?.id).toBe('b');
    expect(currentTask([t('a', '1', 'in_progress'), t('b', '3', 'completed')])?.id).toBe('a');
    // initial task still open + a newer re-investigation: the re-investigation
    expect(currentTask([t('re', '2026-11-26', 'pending'), t('init', '2026-11-15', 'in_progress')])?.id).toBe('re');
    expect(currentTask([])).toBeNull();
    expect(currentTask(null)).toBeNull();
    expect(openTasksInOrder([t('b', '2', 'pending'), t('x', '9', 'completed'), t('a', '1', 'in_progress')]).map((x) => x.id)).toEqual(['a', 'b']);
    expect(isOpenTask(t('a', '1', 'pending'))).toBe(true);
    expect(isOpenTask(t('a', '1', 'completed'))).toBe(false);
    expect(isOpenTask(null)).toBe(false);
  });
  it('items left: arrow dots point at other open tasks with items left', () => {
    const t = (id: string, created: string, status = 'pending') => ({ id, created_at: created, status });
    const three = [t('a', '1'), t('b', '2'), t('c', '3'), t('x', '0', 'completed')];
    const left = (m: Record<string, number>) => new Map<string, TaskLeft>(Object.entries(m).map(([k, n]) => [k, { left: n, requiredLeft: 0 }]));
    expect(switchDots(taskSwitch(three, null), left({ a: 2, c: 1 }))).toEqual({ prev: true, next: false });
    expect(switchDots(taskSwitch(three, 'b'), left({ a: 0, c: 1 }))).toEqual({ prev: false, next: true });
    expect(switchDots(taskSwitch(three, 'a'), left({ a: 3, b: 0, c: 0 }))).toEqual({ prev: false, next: false });
    // a completed task never carries a dot (it is not in the switch)
    expect(switchDots(taskSwitch(three, 'a'), left({ x: 4 }))).toEqual({ prev: false, next: false });
  });
  it('items left: notice on the Messages tab until every item of every open task is ticked', () => {
    const t = (id: string, created: string, status = 'pending') => ({ id, created_at: created, status });
    const L = (left: number, requiredLeft = 0): TaskLeft => ({ left, requiredLeft });
    const one = taskSwitch([t('a', '1')], null);
    expect(itemsLeftNotice(one, new Map([['a', L(3, 2)]]))).toEqual({ text: '3 items left · 2 required', tone: 'needs', taskId: 'a' });
    expect(itemsLeftNotice(one, new Map([['a', L(1)]]))).toEqual({ text: '1 item left', tone: 'info', taskId: 'a' });
    expect(itemsLeftNotice(one, new Map([['a', L(0)]]))).toBeNull();
    expect(itemsLeftNotice(one, new Map())).toBeNull();
    const two = [t('a', '1'), t('b', '2')];
    // shown task (b, the latest) is done: the notice names the other task and opens it
    expect(itemsLeftNotice(taskSwitch(two, null), new Map([['a', L(2, 1)], ['b', L(0)]])))
      .toEqual({ text: '2 items left on Task 1 · 1 required', tone: 'needs', taskId: 'a' });
    // both have items left: totals, and the shown task is opened
    expect(itemsLeftNotice(taskSwitch(two, null), new Map([['a', L(2)], ['b', L(3, 1)]])))
      .toEqual({ text: '5 items left on 2 tasks · 1 required', tone: 'needs', taskId: 'b' });
    // no open task (all completed): nothing
    expect(itemsLeftNotice(taskSwitch([t('a', '1', 'completed')], null), new Map([['a', L(2)]]))).toBeNull();
  });
  it('task switch: current by default, the chosen one while it is open, "Task 1 of 2" only with several open', () => {
    const t = (id: string, created: string, status: string) => ({ id, created_at: created, status });
    const two = [t('init', '1', 'in_progress'), t('re', '2', 'pending'), t('old', '0', 'completed')];
    const def = taskSwitch(two, null);
    expect(def).toMatchObject({ index: 1, count: 2, label: 'Task 2 of 2' });
    expect(def.task?.id).toBe('re');
    expect(stepTask(def, -1)).toBe('init');
    expect(stepTask(def, 1)).toBeNull();
    const chosen = taskSwitch(two, 'init');
    expect(chosen.task?.id).toBe('init');
    expect(chosen.label).toBe('Task 1 of 2');
    expect(stepTask(chosen, -1)).toBeNull();
    expect(stepTask(chosen, 1)).toBe('re');
    // a chosen task that was completed (or is unknown) falls back to the current one
    expect(taskSwitch([t('init', '1', 'completed'), t('re', '2', 'pending')], 'init')).toMatchObject({ count: 1, label: null, index: 0 });
    expect(taskSwitch([t('init', '1', 'completed'), t('re', '2', 'pending')], 'init').task?.id).toBe('re');
    // no open task: the newest task, shown as done
    const none = taskSwitch([t('a', '1', 'completed'), t('b', '2', 'cancelled')], null);
    expect(none).toMatchObject({ count: 0, label: null, index: 0 });
    expect(none.task?.id).toBe('b');
    expect(taskSwitch(null, null).task).toBeNull();
  });
  it('checklist rows of one task only (no doubled items)', () => {
    const r = (id: string, task: string | undefined) => ({ checklist_item_id: id, task_id: task });
    const rows = [r('a1', 'A'), r('b1', 'B'), r('a2', 'A'), r('b2', 'B')];
    expect(rowsForTask(rows, 'A').map((x) => x.checklist_item_id)).toEqual(['a1', 'a2']);
    expect(rowsForTask(rows, 'C')).toEqual([]);
    // task not known yet: never a merged list
    expect(rowsForTask(rows, null)).toEqual([]);
    expect(rowsForTask([r('a1', 'A'), r('a2', 'A')], null)).toHaveLength(2);
    // caches written before task_id was read
    expect(rowsForTask([r('x', undefined)], 'A')).toHaveLength(1);
  });
  it('mark task done becomes primary when nothing required is left', () => {
    expect(doneIsPrimary({ total: 3, requiredLeft: 0 })).toBe(true);
    expect(doneIsPrimary({ total: 3, requiredLeft: 1 })).toBe(false);
    expect(doneIsPrimary({ total: 0, requiredLeft: 0 })).toBe(false);
  });
});

describe('"N photos sent · checking"', () => {
  const r = { id: 'odo', categoryCode: 'odometer', state: 'todo' as TickState };
  it('queued files of the category are on the phone; wording follows the signal', () => {
    const items = [item('queued', 'odometer', [file('a'), file('b')])];
    expect(captureLine(r, items, [], true)).toEqual({ onPhone: 2, sent: 0, text: 'Sending 2 photos…' });
    expect(captureLine(r, items, [], false).text).toBe('2 photos saved on phone');
  });
  it('stored files wait for the tick', () => {
    expect(captureLine(r, [item('stored', 'odometer', [file('a'), file('b')])], [], true))
      .toEqual({ onPhone: 0, sent: 2, text: '2 photos sent · checking' });
    expect(captureLine(r, [item('processed', 'odometer', [file('a')])], [], true).text).toBe('1 photo sent · checking');
  });
  it('both at once', () => {
    const items = [item('stored', 'odometer', [file('a'), file('b')]), item('uploading', 'odometer', [file('c')])];
    expect(captureLine(r, items, [], true).text).toBe('Sending 1 photo… · 2 sent · checking');
  });
  it('other categories and other cases do not count; a file picked for the item does', () => {
    const items = [item('stored', 'chassis', [file('a')]), item('stored', null, [file('b', { checklist_item_id: 'odo' })])];
    expect(captureLine(r, items, [], true)).toMatchObject({ sent: 1, onPhone: 0 });
  });
  it('server files labelled with the category count once (dedup by hash)', () => {
    const items = [item('stored', 'odometer', [file('a')])];
    expect(captureLine(r, items, [server('a', ['odometer']), server('z', ['odometer']), server('y', ['chassis'])], true))
      .toMatchObject({ sent: 2, text: '2 photos sent · checking' });
  });
  it('documents are files', () => {
    expect(captureLine(r, [item('stored', 'odometer', [file('a', { evidence_type: 'document' })])], [], true).text).toBe('1 file sent · checking');
  });
  it('nothing once ticked or without files', () => {
    expect(captureLine({ ...r, state: 'done' }, [item('stored', 'odometer', [file('a')])], [], true).text).toBeNull();
    expect(captureLine(r, [], [], true)).toEqual({ onPhone: 0, sent: 0, text: null });
  });
  it('an item without a category only counts files picked for it', () => {
    const none = { id: 'x', categoryCode: null, state: 'todo' as TickState };
    expect(captureLine(none, [item('stored', null, [file('a')])], [server('b', ['odometer'])], true).text).toBeNull();
  });
});

describe('needed / done grouping', () => {
  const rows = [
    row('opt1', false, 'a'), row('req1', true, 'b'), row('done1', true, 'c', { evidence_count: 2 }), row('req2', true, null),
    row('opt2', false, null), row('done2', false, 'd'),
  ];
  const states = new Map<string, TickState>([['done1', 'done'], ['done2', 'done'], ['req1', 'pending']]);
  it('required first, then optional, in checklist order; done in checklist order', () => {
    const g = groupChecklist(rows, states, [], [], true);
    expect(g.needed.map((x) => x.id)).toEqual(['req1', 'req2', 'opt1', 'opt2']);
    expect(g.required.map((x) => x.id)).toEqual(['req1', 'req2']);
    expect(g.optional.map((x) => x.id)).toEqual(['opt1', 'opt2']);
    expect(g.done.map((x) => x.id)).toEqual(['done1', 'done2']);
    expect(g.needed[0]).toMatchObject({ required: true, state: 'pending', categoryCode: 'b' });
  });
  it('checking lines', () => {
    const g = groupChecklist(rows, states, [item('stored', 'b', [file('a')])], [], true);
    expect(g.needed[0]?.capture.text).toBe('1 photo sent · checking');
    expect(anyChecking(g)).toBe(true);
    expect(anyChecking(groupChecklist(rows, states, [], [], true))).toBe(false);
  });
});

describe('done thumbnails', () => {
  it('images labelled with the category, then +more up to the server count', () => {
    const imgs = [server('1', ['c']), server('2', ['c']), server('3', ['x']), server('4', ['c']), server('5', ['c']), server('6', ['c'], 'document')];
    const t = doneThumbs({ categoryCode: 'c' }, 6, imgs);
    expect(t.shown.map((f) => f.key)).toEqual(['1', '2', '4']);
    expect(t).toMatchObject({ more: 3, count: 6 });
  });
  it('a count when nothing matches', () => {
    expect(doneThumbs({ categoryCode: null }, 2, [server('1', ['c'])])).toMatchObject({ shown: [], more: 2, count: 2 });
  });
});
