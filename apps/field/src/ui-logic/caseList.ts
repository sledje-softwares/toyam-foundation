// View-model for the case list ("Which case next?"): greeting, summary, ordering, short insurer name,
// one status chip and checklist progress per card, and the single status line. Pure, no React Native.
import type { CaseRow } from '../lib/cases';
import { isPending, type OutboxItem } from '../outbox/types';
import { isOverdue, type TaskInfo } from './caseCards';

/** Status colour meaning (docs/16): blue action, green done, amber needs you, red late/failed, grey info. */
export type Tone = 'blue' | 'green' | 'amber' | 'red' | 'grey';

/** "ICICI Lombard General Insurance Company Limited" → "ICICI Lombard"; "IndusInd General Insurance (formerly Reliance)" → "IndusInd". */
export function insurerShortName(name: string | null | undefined): string {
  let n = (name ?? '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  // cut at the first generic company word; keep at least the first word
  const m = /\b(general|life|health|insurance|assurance|co\.?|company|corporation|corp\.?|ltd\.?|limited|pvt\.?|private)\b/i.exec(n);
  if (m && m.index > 0) n = n.slice(0, m.index).trim();
  n = n.replace(/[,.\-–]+$/, '').trim();
  if (!n) return (name ?? '').trim();
  return n;
}

export function greeting(now: Date, fullName: string | null | undefined): string {
  const h = now.getHours();
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const first = (fullName ?? '').trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

/** Initials for the avatar button (max two letters); "?" when the name is not known. */
export function initials(fullName: string | null | undefined): string {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const a = parts[0]![0]!;
  const b = parts.length > 1 ? parts[parts.length - 1]![0]! : '';
  return (a + b).toUpperCase();
}

export interface CardExtras {
  claim_no: string | null;
  /** Checklist items of the case's open tasks. */
  items: { done: boolean; required: boolean }[];
}

/** "2 cases · 1 overdue" (open cases only). */
export function summaryLine(openCount: number, overdue: number): string {
  const base = `${openCount} ${openCount === 1 ? 'case' : 'cases'}`;
  return overdue > 0 ? `${base} · ${overdue} overdue` : base;
}

const DAY = 86_400_000;

function startOfDay(d: Date): number { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Chip { text: string; tone: Tone }

/** The one chip of a card: Overdue 2 d (red), Due today (amber) / tomorrow / 3 Dec (grey), Done (green). */
export function dueChip(due: string | null | undefined, now: Date, completed: boolean): Chip | null {
  if (completed) return { text: 'Done', tone: 'green' };
  if (!due) return null;
  const t = new Date(due);
  if (Number.isNaN(t.getTime())) return null;
  if (isOverdue(due, now)) {
    const days = Math.floor((startOfDay(now) - startOfDay(t)) / DAY);
    return { text: days >= 1 ? `Overdue ${days} d` : 'Overdue', tone: 'red' };
  }
  const diff = Math.round((startOfDay(t) - startOfDay(now)) / DAY);
  if (diff === 0) return { text: 'Due today', tone: 'amber' };
  if (diff === 1) return { text: 'Due tomorrow', tone: 'grey' };
  return { text: `Due ${t.getDate()} ${MONTHS[t.getMonth()]}`, tone: 'grey' };
}

export interface ProgressView { fraction: number; text: string; requiredLeft: number }

export function progressView(items: readonly { done: boolean; required: boolean }[]): ProgressView | null {
  if (items.length === 0) return null;
  const done = items.filter((i) => i.done).length;
  const requiredLeft = items.filter((i) => i.required && !i.done).length;
  const text = `${done} of ${items.length}${requiredLeft > 0 ? ` · ${requiredLeft} required left` : ''}`;
  return { fraction: done / items.length, text, requiredLeft };
}

export interface CaseCard {
  caseId: string;
  title: string;
  chip: Chip | null;
  /** "Claim 3126349032 · IndusInd"; the claim part only when known. */
  facts: string;
  taskTitle: string | null;
  progress: ProgressView | null;
  newMessage: boolean;
  a11y: string;
}

export function caseCard(row: CaseRow, task: TaskInfo | undefined, extras: CardExtras | undefined, now: Date, completed: boolean): CaseCard {
  const insurer = insurerShortName(row.insurer_name);
  const facts = [extras?.claim_no ? `Claim ${extras.claim_no}` : null, insurer || null].filter(Boolean).join(' · ');
  const chip = dueChip(completed ? null : task?.due_at, now, completed);
  const progress = completed ? null : progressView(extras?.items ?? []);
  const newMessage = !completed && row.unread_count > 0;
  const taskTitle = !completed && task?.title ? task.title : null;
  const a11y = [row.case_ref, chip?.text, facts, taskTitle, progress?.text, newMessage ? 'New message' : null].filter(Boolean).join('. ');
  return { caseId: row.case_id, title: row.case_ref, chip, facts, taskTitle, progress, newMessage, a11y };
}

/** Overdue first, then earliest due date (none last), then newest activity. Completed cases: newest activity first. */
export function sortCases(rows: readonly CaseRow[], tasks: Record<string, TaskInfo | undefined>, now: Date, completed: boolean): CaseRow[] {
  const act = (r: CaseRow) => (r.last_message_at ? new Date(r.last_message_at).getTime() : 0);
  const due = (r: CaseRow) => { const d = tasks[r.case_id]?.due_at; return d ? new Date(d).getTime() : Infinity; };
  return [...rows].sort((a, b) => {
    if (!completed) {
      const oa = isOverdue(tasks[a.case_id]?.due_at, now) ? 0 : 1;
      const ob = isOverdue(tasks[b.case_id]?.due_at, now) ? 0 : 1;
      if (oa !== ob) return oa - ob;
      const da = due(a); const db = due(b);
      if (da !== db) return da < db ? -1 : 1;
    }
    return act(b) - act(a);
  });
}

export function overdueCount(rows: readonly CaseRow[], tasks: Record<string, TaskInfo | undefined>, now: Date): number {
  return rows.filter((r) => isOverdue(tasks[r.case_id]?.due_at, now)).length;
}

/** Files still on the phone (queued, sending, held), for the status line. */
export function pendingFileCount(items: readonly OutboxItem[]): number {
  return items.filter(isPending).reduce((n, i) => n + (i.files.length || 1), 0);
}

export interface StatusLineView { text: string; tone: Tone; tappable: boolean }

/** One plain line: has everything reached the office? */
export function statusLine(online: boolean, waitingFiles: number, syncedLabel: string | null): StatusLineView {
  if (waitingFiles > 0) {
    const n = `${waitingFiles} ${waitingFiles === 1 ? 'file' : 'files'}`;
    return { text: online ? `${n} sending` : `${n} waiting for signal`, tone: 'amber', tappable: true };
  }
  if (!online) return { text: syncedLabel ? `No signal · cases updated ${syncedLabel}` : 'No signal · showing saved cases', tone: 'grey', tappable: false };
  return { text: 'Everything sent', tone: 'green', tappable: true };
}
