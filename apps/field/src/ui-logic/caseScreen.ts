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

/** "Checklist 4 left" / "Checklist" (nothing left or no checklist). Counts every item not ticked yet. */
export function checklistTabLabel(rows: readonly { state: TickState }[]): string {
  const left = rows.filter((r) => r.state !== 'done').length;
  return left > 0 ? `Checklist ${left} left` : 'Checklist';
}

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
}

export type ChipTone = 'info' | 'warning' | 'danger' | 'success';

export interface DueChip { text: string; tone: ChipTone }

const DAY = 86_400_000;
/** India time (+05:30): the calendar day of a moment, as a day number. */
const istDay = (ms: number) => Math.floor((ms + 5.5 * 3_600_000) / DAY);

/** "Overdue 2 d" (red), "Due today" (amber), "Due 03/12/2026" (grey); null without a due date. */
export function dueChip(due: string | null | undefined, now: Date): DueChip | null {
  if (!due) return null;
  const t = Date.parse(due);
  if (Number.isNaN(t)) return null;
  const days = istDay(now.getTime()) - istDay(t);
  if (t < now.getTime()) {
    return days >= 1 ? { text: `Overdue ${days} d`, tone: 'danger' } : { text: 'Due today', tone: 'danger' };
  }
  if (days === 0) return { text: 'Due today', tone: 'warning' };
  return { text: `Due ${formatDmy(due)}`, tone: 'info' };
}

export interface ProgressLine {
  done: number;
  total: number;
  requiredLeft: number;
  fraction: number;
  /** "3 of 7 · 2 required left", "3 of 7 done", "All 7 done", "No checklist yet" */
  text: string;
  /** amber while required items are left, green when all are done */
  tone: 'warning' | 'success' | 'info';
}

export function progressLine(rows: readonly { state: TickState; required: boolean }[]): ProgressLine {
  const total = rows.length;
  const done = rows.filter((r) => r.state === 'done').length;
  const requiredLeft = rows.filter((r) => r.required && r.state !== 'done').length;
  const fraction = total === 0 ? 0 : done / total;
  if (total === 0) return { done, total, requiredLeft, fraction, text: 'No checklist yet', tone: 'info' };
  if (done === total) return { done, total, requiredLeft, fraction, text: `All ${total} done`, tone: 'success' };
  const text = requiredLeft > 0 ? `${done} of ${total} · ${requiredLeft} required left` : `${done} of ${total} done`;
  return { done, total, requiredLeft, fraction, text, tone: requiredLeft > 0 ? 'warning' : 'info' };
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

/** The task the card shows: the open one due first (no due date last), then the oldest. */
export function cardTask<T extends Pick<TaskDetails, 'status' | 'due_at' | 'created_at'>>(tasks: readonly T[] | null | undefined): T | null {
  const open = (tasks ?? []).filter((t) => t.status === 'pending' || t.status === 'in_progress');
  open.sort((a, b) => {
    const da = a.due_at ? Date.parse(a.due_at) : Infinity;
    const db = b.due_at ? Date.parse(b.due_at) : Infinity;
    if (da !== db) return da - db;
    return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
  });
  return open[0] ?? null;
}

/** The card's task: the open one (cardTask), else the newest task (shown as done). */
export function shownTask<T extends Pick<TaskDetails, 'status' | 'due_at' | 'created_at'>>(tasks: readonly T[] | null | undefined): T | null {
  const open = cardTask(tasks);
  if (open) return open;
  let newest: T | null = null;
  for (const t of tasks ?? []) if (!newest || t.created_at > newest.created_at) newest = t;
  return newest;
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
  /** not ticked: required first, then optional, each in checklist order */
  needed: ItemRow[];
  /** ticked, in checklist order */
  done: ItemRow[];
}

/**
 * NEEDED and DONE. `rows` come in checklist order (v_case_checklist.position); `states` from checklistView (done /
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
  return {
    needed: [...needed.filter((r) => r.required), ...needed.filter((r) => !r.required)],
    done: all.filter((r) => r.state === 'done'),
  };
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

/** "Mark task done" is the strong button once nothing required is left (and something is on the checklist). */
export const doneIsPrimary = (p: Pick<ProgressLine, 'requiredLeft' | 'total'>): boolean => p.total > 0 && p.requiredLeft === 0;
