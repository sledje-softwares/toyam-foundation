// D83: choosing sent photos for a PDF (docs/21-images-and-pdfs/E-compiled-pdf.md). Pure: no React Native imports.
import type { ThreadFile, ThreadRow } from '../thread/model';

/** request_compiled_pdf accepts 1 to 50 photos. */
export const PDF_MAX_PHOTOS = 50;
export const PDF_NAME_MIN = 3;
export const PDF_NAME_MAX = 80;

const PHONE_SOURCES = new Set(['camera', 'gallery', 'share']);

/**
 * A tile can be a page when it is the operator's own photo, stored on the server (evidence id, nothing pending),
 * of the task shown (the server checks again: other task, withdrawn, not own -> refused), from the phone.
 * Files of older caches carry no task / source: allowed here, the server decides.
 */
export function isSelectable(f: ThreadFile, row: Pick<ThreadRow, 'mine' | 'withdrawn'>, taskId: string | null): boolean {
  if (!taskId || !row.mine || row.withdrawn) return false;
  if (f.kind !== 'image' || !f.evidenceId || f.state !== null) return false;
  if (f.taskId !== undefined && f.taskId !== null && f.taskId !== taskId) return false;
  if (f.captureSource !== undefined && f.captureSource !== null && !PHONE_SOURCES.has(f.captureSource)) return false;
  return true;
}

/** Tap on a tile: add at the end (next page) or remove; nothing past the maximum. */
export function toggle(selected: readonly string[], id: string, max = PDF_MAX_PHOTOS): string[] {
  if (selected.includes(id)) return selected.filter((x) => x !== id);
  if (selected.length >= max) return [...selected];
  return [...selected, id];
}

/** Page order in the sheet: move one page up (-1) or down (+1). */
export function move(selected: readonly string[], id: string, by: -1 | 1): string[] {
  const i = selected.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= selected.length) return [...selected];
  const out = [...selected];
  out[i] = out[j] as string;
  out[j] = id;
  return out;
}

/** 1-based page number of a selected tile, else null. */
export function pageNumber(selected: readonly string[], id: string | null): number | null {
  if (!id) return null;
  const i = selected.indexOf(id);
  return i < 0 ? null : i + 1;
}

/** The checklist item every chosen photo is attached to, else null (no pre-selection). */
export function commonChecklistItem(itemOf: ReadonlyMap<string, string | null>, selected: readonly string[]): string | null {
  let common: string | null = null;
  for (const id of selected) {
    const it = itemOf.get(id) ?? null;
    if (!it) return null;
    if (common === null) common = it;
    else if (common !== it) return null;
  }
  return common;
}

/** Spaces collapsed, ends trimmed: what the server stores. */
export function normalisePdfName(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** null when the name can be sent, else what to tell the operator. */
export function checkPdfName(s: string): string | null {
  const t = normalisePdfName(s);
  const n = [...t].length;
  if (n === 0) return 'Give the PDF a name, e.g. RC copy.';
  if (n < PDF_NAME_MIN) return `The name needs at least ${PDF_NAME_MIN} characters.`;
  if (n > PDF_NAME_MAX) return `The name can be at most ${PDF_NAME_MAX} characters (this one has ${n}).`;
  if (/[\u0000-\u001f\u007f]/.test(t)) return 'The name has characters that cannot be used.';
  return null;
}

export function selectedText(n: number): string {
  return n === 1 ? '1 selected' : `${n} selected`;
}

/** Why a request failed, in plain words (compiled_pdf_jobs.last_error or the held reason). */
export function pdfFailureText(reason: string | null): string {
  switch (reason) {
    case 'too_large': return 'The photos are too large for one PDF (25 MB). Choose fewer.';
    case 'no_pages': return 'None of the photos could be used.';
    case 'already_on_case': return 'This PDF is already on the case.';
    case 'rejected': return 'The office system refused it: a photo was withdrawn or the task closed.';
    case 'no_task': return 'Your task on this case is closed.';
    default: return 'Something went wrong on the server.';
  }
}
