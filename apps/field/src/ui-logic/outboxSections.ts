// Outbox screen sections (docs/16): Needs you / Waiting for signal / Sending / Sent today.
// Built on outboxRows (state words, retry rules); adds case ref, thumbnail, one chip per row.
import { isPending, type OutboxItem } from '../outbox/types';
import { outboxRows, type OutboxRow } from './outboxRows';
import type { Tone } from './caseList';

export type SectionKey = 'needs_you' | 'waiting' | 'sending' | 'sent';

export interface SectionRow {
  messageId: string;
  caseId: string;
  caseRef: string;
  /** Category ("Odometer") or "Message" / "Photo". */
  title: string;
  /** "3 files" / "Note" */
  count: string;
  /** file:// URI of the first image (512 px copy when present), or null */
  thumb: string | null;
  chip: { text: string; tone: Tone };
  detail: string | null;
  canRetry: boolean;
  files: OutboxRow['files'];
}

export interface Section { key: SectionKey; title: string; rows: SectionRow[]; collapsed: boolean }

const SECTION_TITLES: Record<SectionKey, string> = {
  needs_you: 'Needs you', waiting: 'Waiting for signal', sending: 'Sending', sent: 'Sent today',
};

/** "odometer_reading" → "Odometer reading". */
export function categoryLabel(code: string | null | undefined): string | null {
  if (!code) return null;
  const t = code.replace(/_/g, ' ').trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : null;
}

function thumbOf(item: OutboxItem): string | null {
  for (const f of item.files) {
    if (f.evidence_type !== 'photo' && !f.mime_type.startsWith('image/')) continue;
    // the thumbnail copy (512 px; 384 px in items saved before D73), else the original
    return (f.copies?.find((c) => c.width === 512) ?? f.copies?.find((c) => c.width === 384))?.local_path ?? f.local_path;
  }
  return null;
}

function sectionOf(r: OutboxRow, online: boolean): SectionKey {
  if (r.state === 'sending') return 'sending';
  if (r.state === 'stuck' && online) return 'needs_you';
  return 'waiting';
}

function chipOf(r: OutboxRow, online: boolean): SectionRow['chip'] {
  if (r.state === 'sending') return { text: r.stateText, tone: 'blue' };
  if (r.state === 'stuck' && online) return { text: 'Not sent', tone: 'red' };
  if (r.state === 'held') return { text: 'With the office', tone: 'amber' };
  return { text: online ? 'Waiting' : 'No signal', tone: online ? 'grey' : 'amber' };
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function outboxSections(
  items: readonly OutboxItem[], online: boolean, caseRefOf: (caseId: string) => string, now: Date,
): Section[] {
  const byId = new Map(items.map((i) => [i.client_message_id, i]));
  const buckets: Record<SectionKey, SectionRow[]> = { needs_you: [], waiting: [], sending: [], sent: [] };
  for (const r of outboxRows(items, online)) {
    const it = byId.get(r.messageId)!;
    buckets[sectionOf(r, online)].push({
      messageId: r.messageId, caseId: r.caseId, caseRef: caseRefOf(r.caseId),
      title: categoryLabel(it.category_code) ?? (r.total === 0 ? 'Message' : 'Photos'),
      count: r.total === 0 ? 'Note' : r.title, thumb: thumbOf(it),
      chip: chipOf(r, online), detail: r.detail, canRetry: r.canRetry, files: r.files,
    });
  }
  for (const it of items) {
    if (isPending(it)) continue;
    const at = it.stored_at ? new Date(it.stored_at) : null;
    if (!at || Number.isNaN(at.getTime()) || !sameDay(at, now)) continue;
    buckets.sent.push({
      messageId: it.client_message_id, caseId: it.case_id, caseRef: caseRefOf(it.case_id),
      title: categoryLabel(it.category_code) ?? (it.files.length === 0 ? 'Message' : 'Photos'),
      count: it.files.length === 0 ? 'Note' : it.files.length === 1 ? '1 file' : `${it.files.length} files`,
      thumb: thumbOf(it), chip: { text: 'Sent', tone: 'green' }, detail: null, canRetry: false, files: [],
    });
  }
  return (['needs_you', 'waiting', 'sending', 'sent'] as const)
    .filter((k) => buckets[k].length > 0)
    .map((k) => ({ key: k, title: SECTION_TITLES[k], rows: buckets[k], collapsed: k === 'sent' }));
}

export function sectionsRetryable(sections: readonly Section[]): number {
  return sections.reduce((n, s) => n + s.rows.filter((r) => r.canRetry).length, 0);
}
