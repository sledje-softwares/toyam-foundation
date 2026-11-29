// View-model for the case list cards: due date (dd/mm/yyyy), overdue, files waiting, relative "updated" line.
import { isPending, type OutboxItem } from '../outbox/types';
import type { CaseRow } from '../lib/cases';

/** The open task of a case as the card shows it (tasks are readable by the assignee under RLS). */
export interface TaskInfo { case_id: string; title: string; due_at: string | null; status: string }

// TODO(field-foundation): replace with G's formatDmy.
export function dmy(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  // India time, no matter the phone's zone (office dates are entered in IST)
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
  return p; // en-GB gives dd/mm/yyyy
}

/** The most urgent open task per case: earliest due date first, tasks without a due date last. */
export function taskByCase(tasks: readonly TaskInfo[]): Record<string, TaskInfo> {
  const out: Record<string, TaskInfo> = {};
  for (const t of tasks) {
    if (t.status !== 'pending' && t.status !== 'in_progress') continue;
    const cur = out[t.case_id];
    if (!cur) { out[t.case_id] = t; continue; }
    const a = t.due_at ? new Date(t.due_at).getTime() : Infinity;
    const b = cur.due_at ? new Date(cur.due_at).getTime() : Infinity;
    if (a < b) out[t.case_id] = t;
  }
  return out;
}

/** Files still on this phone per case (queued, sending or held). */
export function waitingByCase(items: readonly OutboxItem[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) {
    if (!isPending(it)) continue;
    out[it.case_id] = (out[it.case_id] ?? 0) + (it.files.length > 0 ? it.files.length : 1);
  }
  return out;
}

export function isOverdue(due: string | null | undefined, now: Date): boolean {
  if (!due) return false;
  const t = new Date(due).getTime();
  return !Number.isNaN(t) && t < now.getTime();
}

export interface CaseCardView {
  caseId: string;
  heading: string;
  sub: string;
  taskTitle: string | null;
  dueText: string | null;
  overdue: boolean;
  waitingText: string | null;
  unread: number;
  a11y: string;
}

export function caseCardView(row: CaseRow, task: TaskInfo | undefined, waiting: number, now: Date, completed: boolean): CaseCardView {
  const due = completed ? null : task?.due_at ?? null;
  const overdue = !completed && isOverdue(due, now);
  const dueD = dmy(due);
  const dueText = dueD ? (overdue ? `Overdue · was due ${dueD}` : `Due ${dueD}`) : null;
  const waitingText = waiting > 0 ? `${waiting} ${waiting === 1 ? 'file' : 'files'} waiting to send` : null;
  const sub = `${row.case_ref} · ${row.insurer_name}`;
  const heading = row.title ?? row.case_ref;
  const a11y = [heading, sub, task?.title, dueText, waitingText, row.unread_count > 0 ? `${row.unread_count} unread` : null].filter(Boolean).join('. ');
  return {
    caseId: row.case_id, heading, sub, taskTitle: task && !completed ? task.title : null, dueText, overdue, waitingText,
    unread: row.unread_count, a11y,
  };
}

export function emptyListView(tab: 'open' | 'completed', otherCount: number): { title: string; body: string; action: string | null } {
  if (tab === 'open') {
    return {
      title: 'No open cases right now',
      body: 'New work from the office appears here. Pull down to check for new cases.',
      action: otherCount > 0 ? 'See completed cases' : null,
    };
  }
  return { title: 'No completed cases yet', body: 'Cases move here after the office closes your task.', action: 'Back to open cases' };
}

/** "Updated 5 min ago" under the offline banner. */
export function offlineBannerText(lastUpdatedLabel: string | null): string {
  return lastUpdatedLabel
    ? `You are offline. Showing cases saved on this phone (${lastUpdatedLabel}).`
    : 'You are offline. Showing cases saved on this phone.';
}
