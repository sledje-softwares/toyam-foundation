// D83: the "Making PDF..." rows at the end of a case thread, from the phone's queue and the operator's job rows.
// Pure: no React Native imports.
import { pdfFailureText } from './selection';
import type { PdfJob, PendingPdf } from './types';

export type PdfRowState = 'making' | 'waiting' | 'failed' | 'held';

export interface PdfRow {
  key: string;
  title: string;
  pages: number | null;
  state: PdfRowState;
  text: string;
  /** server job to retry (failed) */
  retryJobId: string | null;
  /** phone copy to remove (held / failed) */
  removeId: string | null;
}

/**
 * One row per request not yet in the thread: queued / running on the server or on its way -> "Making PDF...";
 * saved while offline -> waiting; failed for good -> failed (Try again); refused at once -> held (Remove).
 * A request whose message is in the thread, or whose job is done / skipped, has no row.
 */
export function pdfRows(caseId: string, requests: readonly PendingPdf[], jobs: readonly PdfJob[],
                        threadClientIds: ReadonlySet<string>, online: boolean): PdfRow[] {
  const byClient = new Map(jobs.filter((j) => j.case_id === caseId).map((j) => [j.client_request_id, j] as const));
  const out: PdfRow[] = [];
  const seen = new Set<string>();
  const fromJob = (j: PdfJob, removeId: string | null, pages: number | null): PdfRow | null => {
    if (j.status === 'done' || j.status === 'skipped') return null;
    const name = `${j.title}.pdf`;
    if (j.status === 'failed') {
      return { key: j.client_request_id, title: name, pages, state: 'failed', text: `Could not make the PDF. ${pdfFailureText(j.last_error)}`, retryJobId: j.id, removeId };
    }
    return { key: j.client_request_id, title: name, pages, state: 'making', text: 'Making PDF...', retryJobId: null, removeId: null };
  };
  for (const p of requests) {
    if (p.case_id !== caseId) continue;
    seen.add(p.client_request_id);
    if (threadClientIds.has(p.client_request_id)) continue;
    const job = byClient.get(p.client_request_id);
    const pages = p.evidence_ids.length;
    if (job) {
      const r = fromJob(job, p.client_request_id, pages);
      if (r) out.push(r);
      continue;
    }
    const name = `${p.title}.pdf`;
    if (p.state === 'held') {
      out.push({ key: p.client_request_id, title: name, pages, state: 'held', text: `Not sent. ${pdfFailureText(p.held_reason)}`, retryJobId: null, removeId: p.client_request_id });
    } else if (p.state === 'sent' || online) {
      out.push({ key: p.client_request_id, title: name, pages, state: 'making', text: 'Making PDF...', retryJobId: null, removeId: null });
    } else {
      out.push({ key: p.client_request_id, title: name, pages, state: 'waiting', text: 'Saved on this phone, will be sent', retryJobId: null, removeId: p.client_request_id });
    }
  }
  for (const j of jobs) {
    if (j.case_id !== caseId || seen.has(j.client_request_id) || threadClientIds.has(j.client_request_id)) continue;
    const r = fromJob(j, null, j.page_count);
    if (r) out.push(r);
  }
  return out;
}

/** Requests the server has finished with (done / skipped, or the message is in the thread): drop the phone's copy. */
export function finishedRequestIds(jobs: readonly PdfJob[], threadClientIds: ReadonlySet<string>): Set<string> {
  const s = new Set(threadClientIds);
  for (const j of jobs) if (j.status === 'done' || j.status === 'skipped' || j.status === 'failed') s.add(j.client_request_id);
  return s;
}
