// Case screen (docs/16 "Case screen"): "What do I still have to capture?". Pure view logic: the default tab, the
// task card, the NEEDED / DONE grouping of the checklist, the per-item "N photos sent · checking" line between capture
// and the server's tick (D41), the thumbnails of a done item and the Messages unread dot.
import type { OutboxItem } from '../outbox/types';
import type { Msg } from '../cache/caseCache';
import type { ThreadFile } from '../thread/model';
import { formatDmy } from './dates';
import type { ChecklistRow, TickState } from './offline';

// ------------------------------------------------------------------ tabs

export type CaseTab = 'checklist' | 'messages';

/**
 * Tab shown when the case opens: the one the operator chose earlier in this session, else Checklist while required
 * items are left, else Messages. Decided once, when the checklist is first known (a tick arriving later does not move
 * the operator off the tab they are on).
 */
export function defaultTab(requiredLeft: number, remembered: CaseTab | null | undefined): CaseTab {
  if (remembered) return remembered;
  return requiredLeft > 0 ? 'checklist' : 'messages';
}

/** The operator's tab choice per case, for this app session only (not persisted). */
export class TabMemory {
  private chosen = new Map<string, CaseTab>();
  get(caseId: string): CaseTab | null { return this.chosen.get(caseId) ?? null; }
  set(caseId: string, tab: CaseTab): void { this.chosen.set(caseId, tab); }
  clear(): void { this.chosen.clear(); }
}

export const tabMemory = new TabMemory();

// ------------------------------------------------------------------ unread dot on Messages

/**
 * Messages from the office (or the system) the operator has not seen. `readAt` is the newest message time shown on
 * this phone (cache local reads); without it, `listUnread` (the case list's count) is used.
 */
export function unreadCount(
  msgs: readonly Pick<Msg, 'sender_id' | 'created_at'>[], me: string | null, readAt: string | null, listUnread = 0,
): number {
  if (!readAt) return Math.max(0, listUnread);
  const at = Date.parse(readAt);
  return msgs.filter((m) => m.sender_id !== me && m.sender_id !== null && Date.parse(m.created_at) > at).length;
}

// ------------------------------------------------------------------ task card

export interface TaskDetails {
  id: string;
  title: string;
  status: string;
  created_at: string;
  due_at?: string | null;
  instructions?: string | null;
  reason?: string | null;
  location_text?: string | null;
  /** D84: what the office wants the operator (and the AI) to look for; absent in old caches */
  intention?: string | null;
}

/** D84: the intention shows 3 lines; longer text gets "More". */
export const INTENTION_LINES = 3;
export function intentionView(text: string | null | undefined): { text: string; long: boolean } | null {
  const t = (text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!t) return null;
  return { text: t, long: t.split('\n').length > INTENTION_LINES || t.length > 160 };
}

/** Same names as the kit's Chip tones (src/ui/kit.tsx). */
export type ChipTone = 'info' | 'needs' | 'late' | 'done';

export interface DueChip { text: string; tone: ChipTone }

const DAY = 86_400_000;
/** India time (+05:30): the calendar day of a moment, as a day number. */
const istDay = (ms: number) => Math.floor((ms + 5.5 * 3_600_000) / DAY);

/** "Overdue 2 d" (red), "Due today" (amber; red once the time has passed), "Due 03/12/2026" (grey); null without a due date. */
export function dueChip(due: string | null | undefined, now: Date): DueChip | null {
  if (!due) return null;
  const t = Date.parse(due);
  if (Number.isNaN(t)) return null;
  const days = istDay(now.getTime()) - istDay(t);
  if (t < now.getTime()) {
    return days >= 1 ? { text: `Overdue ${days} d`, tone: 'late' } : { text: 'Due today', tone: 'late' };
  }
  if (days === 0) return { text: 'Due today', tone: 'needs' };
  return { text: `Due ${formatDmy(due)}`, tone: 'info' };
}

export interface Fact { label: string; value: string }

/**
 * "Details": only what the operator may read (rule 4: own task row, the insurer's name from field_case_list). Empty
 * values are left out; nothing here repeats the header (case ref, claim number).
 */
export function taskFacts(task: Pick<TaskDetails, 'instructions' | 'reason' | 'location_text'> | null, insurer: string | null): Fact[] {
  const out: Fact[] = [];
  const add = (label: string, v: string | null | undefined) => {
    const t = v?.trim();
    if (t) out.push({ label, value: t });
  };
  add('Insurer', insurer);
  add('Location', task?.location_text);
  add('Instructions', task?.instructions);
  add('Reason', task?.reason);
  return out;
}

// ------------------------------------------------------------------ which task (the checklist belongs to a task)

type TaskLike = Pick<TaskDetails, 'id' | 'status' | 'created_at'>;

const isOpen = (t: Pick<TaskDetails, 'status'>) => t.status === 'pending' || t.status === 'in_progress';
const byCreated = (a: Pick<TaskDetails, 'created_at'>, b: Pick<TaskDetails, 'created_at'>) =>
  a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;

/** The operator's open tasks on the case, oldest first (the order of "Task 1 of 2"). */
export function openTasksInOrder<T extends TaskLike>(tasks: readonly T[] | null | undefined): T[] {
  return (tasks ?? []).filter(isOpen).sort(byCreated);
}

/**
 * The operator's current task on the case: the latest open task they hold; without an open task, the newest task
 * (shown as done). Same rule on the case list card and the case screen, and the camera's default task
 * (capture/context openTaskId).
 */
export function currentTask<T extends TaskLike>(tasks: readonly T[] | null | undefined): T | null {
  const open = openTasksInOrder(tasks);
  if (open.length > 0) return open[open.length - 1] ?? null;
  let newest: T | null = null;
  for (const t of tasks ?? []) if (!newest || t.created_at > newest.created_at) newest = t;
  return newest;
}

export interface TaskSwitch<T> {
  /** the task the card, checklist and progress show */
  task: T | null;
  /** 0-based position among the open tasks (0 when there is no open task) */
  index: number;
  /** open tasks the operator can switch between; the switch shows only when > 1 */
  count: number;
  /** "Task 2 of 2", or null when there is nothing to switch */
  label: string | null;
  /** the open tasks in switch order */
  open: T[];
}

/**
 * The task shown on the case screen: the one the operator switched to (`chosenId`, while it is still open), else the
 * current task (currentTask). Several open tasks are never merged into one list; the card offers "Task 1 of 2".
 */
export function taskSwitch<T extends TaskLike>(tasks: readonly T[] | null | undefined, chosenId: string | null | undefined): TaskSwitch<T> {
  const open = openTasksInOrder(tasks);
  const chosen = chosenId ? open.findIndex((t) => t.id === chosenId) : -1;
  const index = chosen >= 0 ? chosen : Math.max(0, open.length - 1);
  const task = open.length > 0 ? open[index] ?? null : currentTask(tasks);
  return { task, index, count: open.length, label: open.length > 1 ? `Task ${index + 1} of ${open.length}` : null, open };
}

/** The task id of the neighbour in switch order (`step` -1 / +1), clamped; null when there is nothing to switch to. */
export function stepTask(sw: Pick<TaskSwitch<TaskLike>, 'index' | 'open'>, step: -1 | 1): string | null {
  const next = sw.open[sw.index + step];
  return next ? next.id : null;
}

/** Items of one open task not ticked yet (a pending tick still counts as left: D41, the server ticks). */
export interface TaskLeft { left: number; requiredLeft: number }

/**
 * Dots on the "Task 1 of 2" arrows: an arrow carries one while a task on that side still has items left, so a second
 * task is not forgotten while the operator works on the other one.
 */
export function switchDots(
  sw: Pick<TaskSwitch<TaskLike>, 'index' | 'open'>, left: ReadonlyMap<string, TaskLeft>,
): { prev: boolean; next: boolean } {
  const has = (t: TaskLike) => (left.get(t.id)?.left ?? 0) > 0;
  return { prev: sw.open.slice(0, sw.index).some(has), next: sw.open.slice(sw.index + 1).some(has) };
}

export interface ItemsLeftNotice {
  /** "3 items left · 2 required", "1 item left on Task 2", "5 items left on 2 tasks · 1 required" */
  text: string;
  /** needs = a required item is left (amber); info = only optional items are left */
  tone: 'needs' | 'info';
  /** the task the checklist opens on: the shown one if it has items left, else the first open task with items left */
  taskId: string;
}

const items = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;

/**
 * Notice on the Messages tab while any open task the operator holds has checklist items left; null once every item
 * of every open task is ticked (or no task is open). Tapping it opens the checklist on `taskId`.
 */
export function itemsLeftNotice(
  sw: Pick<TaskSwitch<TaskLike>, 'task' | 'open'>, left: ReadonlyMap<string, TaskLeft>,
): ItemsLeftNotice | null {
  const withLeft = sw.open.filter((t) => (left.get(t.id)?.left ?? 0) > 0);
  if (withLeft.length === 0) return null;
  let total = 0;
  let required = 0;
  for (const t of withLeft) {
    const l = left.get(t.id)!;
    total += l.left;
    required += l.requiredLeft;
  }
  const where = sw.open.length < 2
    ? ''
    : withLeft.length === 1 ? ` on Task ${sw.open.indexOf(withLeft[0]!) + 1}` : ` on ${withLeft.length} tasks`;
  const shownHas = !!sw.task && withLeft.some((t) => t.id === sw.task!.id);
  return {
    text: `${items(total)} left${where}${required > 0 ? ` · ${required} required` : ''}`,
    tone: required > 0 ? 'needs' : 'info',
    taskId: shownHas ? sw.task!.id : withLeft[0]!.id,
  };
}

/**
 * Checklist rows of one task (v_case_checklist has one row per item per task; a case with an initial task and a
 * re-investigation would otherwise show every item twice). `taskId` null = the task is not known yet: rows are
 * kept only when they all belong to one task (or carry no task id, caches written before task_id was read).
 */
export function rowsForTask<R extends { task_id?: string | null }>(rows: readonly R[], taskId: string | null | undefined): R[] {
  if (taskId) return rows.filter((r) => r.task_id === taskId || r.task_id === undefined);
  const ids = new Set(rows.map((r) => r.task_id ?? null));
  return ids.size <= 1 ? [...rows] : [];
}

export const isOpenTask = (t: Pick<TaskDetails, 'status'> | null | undefined): boolean => !!t && (t.status === 'pending' || t.status === 'in_progress');

// ------------------------------------------------------------------ checklist tab

export interface CaptureLine {
  /** files of this item still on the phone */
  onPhone: number;
  /** files that reached the office and wait for the tick */
  sent: number;
  /** "2 photos sent · checking", "Sending 2 photos…", "2 photos saved on phone", or null */
  text: string | null;
}

export interface ItemRow {
  id: string;
  text: string;
  state: TickState;
  required: boolean;
  categoryCode: string | null;
  /** shown under the item while it is not ticked */
  capture: CaptureLine;
}

const noun = (n: number, photos: boolean) => (photos ? (n === 1 ? 'photo' : 'photos') : n === 1 ? 'file' : 'files');

type FileLike = { sha256: string; evidence_type: string; checklist_item_id: string | null };
type ItemLike = Pick<OutboxItem, 'case_id' | 'category_code' | 'state' | 'message_id'> & { files: readonly FileLike[] };
type ServerFileLike = Pick<ThreadFile, 'sha256' | 'kind' | 'labels' | 'state' | 'key'>;

const matchesItem = (row: { id: string; categoryCode: string | null }, item: ItemLike, f: FileLike) =>
  f.checklist_item_id === row.id || (row.categoryCode !== null && item.category_code === row.categoryCode);

/**
 * Between capture and the server's tick (D41): files queued with this item's category (or picked for this item) are
 * "on the phone" until stored, then "sent · checking" until the checklist shows the tick. Server files already
 * labelled with the category count as sent too (a checklist read older than the thread). `items` are this case's
 * outbox items, the delivered ones included (thread/model deliveryItems).
 */
export function captureLine(
  row: { id: string; categoryCode: string | null; state: TickState },
  items: readonly ItemLike[],
  serverFiles: readonly ServerFileLike[],
  online: boolean,
): CaptureLine {
  if (row.state === 'done') return { onPhone: 0, sent: 0, text: null };
  const seen = new Set<string>();
  let onPhone = 0;
  let sent = 0;
  let photosOnly = true;
  for (const it of items) {
    const pending = it.state === 'queued' || it.state === 'uploading' || it.state === 'held';
    for (const f of it.files) {
      if (!matchesItem(row, it, f) || seen.has(f.sha256)) continue;
      seen.add(f.sha256);
      if (f.evidence_type !== 'photo') photosOnly = false;
      if (pending || it.message_id === null) onPhone += 1;
      else sent += 1;
    }
  }
  if (row.categoryCode) {
    for (const f of serverFiles) {
      if (f.state !== null) continue; // still on the phone: counted above
      const key = f.sha256 ?? f.key;
      if (seen.has(key) || !f.labels.some((l) => l.code === row.categoryCode)) continue;
      seen.add(key);
      if (f.kind !== 'image') photosOnly = false;
      sent += 1;
    }
  }
  const parts: string[] = [];
  if (onPhone > 0) parts.push(online ? `Sending ${onPhone} ${noun(onPhone, photosOnly)}…` : `${onPhone} ${noun(onPhone, photosOnly)} saved on phone`);
  if (sent > 0) parts.push(onPhone > 0 ? `${sent} sent · checking` : `${sent} ${noun(sent, photosOnly)} sent · checking`);
  return { onPhone, sent, text: parts.length > 0 ? parts.join(' · ') : null };
}

export interface ChecklistGroups {
  /** not ticked: required first, then optional, each in checklist order (= required + optional) */
  needed: ItemRow[];
  /** not ticked and required ("REQUIRED" section) */
  required: ItemRow[];
  /** not ticked and optional ("OPTIONAL" section) */
  optional: ItemRow[];
  /** ticked, in checklist order */
  done: ItemRow[];
}

/**
 * REQUIRED, OPTIONAL (together: needed) and DONE. Required-ness is said once, by the section, never per row.
 * `rows` are one task's rows (rowsForTask) in checklist order (v_case_checklist.position); `states` from checklistView (done /
 * pending / todo; a hollow pending tick is not done).
 */
export function groupChecklist(
  rows: readonly ChecklistRow[],
  states: ReadonlyMap<string, TickState>,
  items: readonly ItemLike[],
  serverFiles: readonly ServerFileLike[],
  online: boolean,
): ChecklistGroups {
  const all: ItemRow[] = rows.map((r) => {
    const state = states.get(r.checklist_item_id) ?? 'todo';
    const base = { id: r.checklist_item_id, categoryCode: r.category_code, state };
    return {
      ...base, text: r.description, required: r.is_mandatory === true,
      capture: captureLine(base, items, serverFiles, online),
    };
  });
  const needed = all.filter((r) => r.state !== 'done');
  const required = needed.filter((r) => r.required);
  const optional = needed.filter((r) => !r.required);
  return { needed: [...required, ...optional], required, optional, done: all.filter((r) => r.state === 'done') };
}

/** True while any not-ticked item has files that reached the office (the checklist is re-read soon). */
export const anyChecking = (g: ChecklistGroups): boolean => g.needed.some((r) => r.capture.sent > 0);

export interface DoneThumbs<F extends ServerFileLike = ServerFileLike> {
  /** up to `max` images to show */
  shown: F[];
  /** "+2" beyond them */
  more: number;
  /** files the server counted for the item (a count when no thumbnail can be matched) */
  count: number;
}

/**
 * Thumbnails of the files that ticked a done item: thread images labelled with the item's category. The thread only
 * holds the latest messages, so `count` falls back to the server's evidence_count.
 */
export function doneThumbs<F extends ServerFileLike>(
  row: { categoryCode: string | null }, evidenceCount: number, images: readonly F[], max = 3,
): DoneThumbs<F> {
  // server files only (state null): a photo still on the phone is not what ticked the item
  const matched = row.categoryCode
    ? images.filter((f) => f.state === null && f.kind === 'image' && f.labels.some((l) => l.code === row.categoryCode))
    : [];
  const count = Math.max(evidenceCount, matched.length);
  const shown = matched.slice(0, max);
  return { shown, more: Math.max(0, count - shown.length), count };
}

/** D82: what an item with files says about them ("1 photo", "3 photos"); one item takes as many as the operator sends. */
export const photoCountText = (n: number): string => `${n} ${n === 1 ? 'photo' : 'photos'}`;

/** "Mark task done" is the strong button once nothing required is left (and something is on the checklist). */
export const doneIsPrimary = (p: { requiredLeft: number; total: number }): boolean => p.total > 0 && p.requiredLeft === 0;
