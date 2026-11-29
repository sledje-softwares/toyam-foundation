import { expect, test } from 'vitest';
import {
  addAttempt, addItemOutcome, addTargets, canRemoveItem, isAddedByYou, itemTextProblem, removeItemOutcome,
} from './checklistEdit';
import type { ChecklistRow } from './offline';

const row = (x: Partial<ChecklistRow> = {}): ChecklistRow => ({
  checklist_item_id: 'i1', description: 'Neighbour', category_code: null, status: 'pending', evidence_count: 0,
  origin: 'field', added_by: 'me', task_id: 't1', ...x,
});

test('text length 3 to 200 after trimming', () => {
  expect(itemTextProblem('  ab  ')).toBeTruthy();
  expect(itemTextProblem(' abc ')).toBe(null);
  expect(itemTextProblem('x'.repeat(200))).toBe(null);
  expect(itemTextProblem('x'.repeat(201))).toBeTruthy();
});

test('same text reuses the client id; changed text or success gets a new one', () => {
  let n = 0;
  const gen = () => `id${++n}`;
  const a = addAttempt(null, ' Ask the guard ', gen);
  expect(a).toEqual({ text: 'Ask the guard', id: 'id1' });
  expect(addAttempt(a, 'Ask the guard', gen).id).toBe('id1');
  expect(addAttempt(a, 'Ask the guard now', gen).id).toBe('id2');
  expect(addAttempt(null, 'Ask the guard', gen).id).toBe('id3');
});

test('remove only own field items without files, ticks, on an open task', () => {
  const open = new Set(['t1']);
  expect(canRemoveItem(row(), 'me', open)).toBe(true);
  expect(canRemoveItem(row({ added_by: 'other' }), 'me', open)).toBe(false);
  expect(canRemoveItem(row({ origin: 'office' }), 'me', open)).toBe(false);
  expect(canRemoveItem(row({ evidence_count: 1 }), 'me', open)).toBe(false);
  expect(canRemoveItem(row({ status: 'captured' }), 'me', open)).toBe(false);
  expect(canRemoveItem(row({ task_id: 't9' }), 'me', open)).toBe(false);
  expect(canRemoveItem(row({ origin: undefined, added_by: undefined }), 'me', open)).toBe(false);
  expect(canRemoveItem(row(), null, open)).toBe(false);
});

test('"Added by you" only for own field items', () => {
  expect(isAddedByYou(row(), 'me')).toBe(true);
  expect(isAddedByYou(row({ added_by: 'x' }), 'me')).toBe(false);
  expect(isAddedByYou(row({ origin: 'office', added_by: 'me' }), 'me')).toBe(false);
});

test('server messages are shown as given; network failures say nothing changed', () => {
  expect(addItemOutcome(null)).toEqual({ kind: 'ok' });
  const full = addItemOutcome({ code: '22023', message: 'You can add at most 20 items to one task' });
  expect(full.kind === 'error' && full.text).toBe('You can add at most 20 items to one task');
  const net = addItemOutcome({ code: null, message: 'Network request failed' });
  expect(net.kind === 'error' && /Nothing was changed/.test(net.text)).toBeTruthy();
  const odd = addItemOutcome({ code: 'XX000', message: 'boom internals' });
  expect(odd.kind === 'error' && !/boom/.test(odd.text)).toBeTruthy();
});

test('remove: refused message shown; already gone counts as removed', () => {
  const r = removeItemOutcome({ code: '42501', message: 'This item already has files; it cannot be removed' });
  expect(r.kind === 'error' && /already has files/.test(r.text)).toBeTruthy();
  expect(removeItemOutcome({ code: 'P0002', message: 'not found' })).toEqual({ kind: 'ok' });
});

test('add targets: open tasks only, oldest first', () => {
  const t = (id: string, status: string, c: string) => ({ id, title: id, status, created_at: c });
  expect(addTargets([t('b', 'pending', '2'), t('a', 'in_progress', '1'), t('c', 'completed', '0')]).map((x) => x.id)).toEqual(['a', 'b']);
  expect(addTargets(null)).toEqual([]);
});
