// D81 "Case info" sheet (docs/11 "Case info"; spec docs/21-images-and-pdfs/C-shared-files-case-info.md). Pure.
// Shows only what the operator could already read (rule 4: cases, parties, own tasks) plus the insurer's files the
// office shared with one of their tasks. Intake values are not shown: their labels are staff-only (open question).
import type { CaseHeader } from '../cache/caseCache';
import type { ThreadFile } from '../thread/model';
import { FULL_ORIGINAL_MAX_BYTES, THUMB_ORIGINAL_MAX_BYTES } from '../thread/sources';
import type { TaskDetails } from './caseScreen';
import type { FileInfoView } from './fileInfo';
import { formatDmy, formatDmyTime } from './dates';

export interface InfoRow { label: string; value: string }
export interface InfoParty { key: string; role: string; name: string; phone: string | null; address: string | null }
export interface InfoTask { id: string; title: string; status: string; rows: InfoRow[] }

export interface CaseInfoView {
  facts: InfoRow[];
  parties: InfoParty[];
  tasks: InfoTask[];
  /** Images with a thumbnail (a copy, or an original small enough): a grid. */
  tiles: ThreadFile[];
  /** PDFs and large images without a copy: rows with a file icon (default until the user decides, D81). */
  rows: ThreadFile[];
}

const ROLE: Record<string, string> = {
  insured: 'Insured', patient: 'Patient', claimant: 'Claimant', nominee: 'Nominee', driver: 'Driver', witness: 'Witness', other: 'Other',
};
const STATUS: Record<string, string> = { pending: 'To do', in_progress: 'In progress', completed: 'Done', cancelled: 'Cancelled' };

function rows(pairs: [string, string | null | undefined][]): InfoRow[] {
  return pairs.flatMap(([label, v]) => {
    const t = v?.trim();
    return t ? [{ label, value: t }] : [];
  });
}

/** An image the grid can show: it has a copy or its original is small enough for a thumbnail. */
export function hasTile(f: Pick<ThreadFile, 'kind' | 'copies' | 'sizeBytes'>): boolean {
  return f.kind === 'image' && (f.copies.length > 0 || (f.sizeBytes ?? Infinity) <= THUMB_ORIGINAL_MAX_BYTES);
}

/** How a shared file opens: images in the app's viewer (when it can load them), everything else via a link. */
export function openWith(f: Pick<ThreadFile, 'kind' | 'copies' | 'sizeBytes'>): 'viewer' | 'link' {
  return f.kind === 'image' && (f.copies.length > 0 || (f.sizeBytes ?? Infinity) <= FULL_ORIGINAL_MAX_BYTES) ? 'viewer' : 'link';
}

export function caseInfoView(header: Partial<CaseHeader> | null, tasks: readonly TaskDetails[] | null, shared: readonly ThreadFile[]): CaseInfoView {
  const facts = header
    ? rows([
        ['Insurer', header.insurer_name],
        ['Claim no.', header.claim_no],
        ['Policy no.', header.policy_no],
        ['Incident date', header.incident_date ? formatDmy(header.incident_date) : null],
        ['Referral note', header.suspicion_summary],
      ])
    : [];
  const parties = (header?.parties ?? [])
    .filter((p) => p.name?.trim())
    .map((p, i) => ({ key: `${p.role}:${i}`, role: ROLE[p.role] ?? 'Other', name: p.name.trim(), phone: p.phone?.trim() || null, address: p.address?.trim() || null }));
  const list = [...(tasks ?? [])].filter((t) => t.status !== 'cancelled').sort((a, b) => b.created_at.localeCompare(a.created_at));
  return {
    facts,
    parties,
    tasks: list.map((t) => ({
      id: t.id, title: t.title, status: STATUS[t.status] ?? t.status,
      rows: rows([
        ['Due', t.due_at ? formatDmyTime(t.due_at) : null],
        ['Location', t.location_text],
        ['Instructions', t.instructions],
        ['Reason', t.reason],
      ]),
    })),
    tiles: shared.filter(hasTile),
    rows: shared.filter((f) => !hasTile(f)),
  };
}

/** Menu entry. */
export function caseInfoMenuLabel(sharedCount: number): string {
  if (sharedCount <= 0) return 'Case info';
  return `Case info · ${sharedCount} ${sharedCount === 1 ? 'file' : 'files'} from the insurer`;
}

export const SHARED_TITLE = 'Files from the insurer';
export const SHARED_NO_COMMENT = 'File from the insurer. To ask the office about it, write in Messages.';
export const LINK_OFFLINE = 'Opening this file needs a connection.';
export const LINK_FAILED = 'The file could not be opened. Try again in a moment.';

/** Shared insurer files carry no comments (comments only on thread files): info without the comment box. */
export function sharedFileInfo(view: FileInfoView): FileInfoView {
  return { ...view, comments: [], count: 0, canComment: false, cannotCommentText: SHARED_NO_COMMENT };
}
