// D85 joining files (pure, tested): R2 key builders (same layout as supabase/functions/_shared/fe-files/logic.ts,
// checked against its parser in joining.test.ts), the size / type guards the app applies before an upload, the JPEG
// plan for card and page photos, and reading the page code from a page photo's device OCR.
import type { CardKind } from './types';

export const MB = 1024 * 1024;

/** fe-files / fe_id_photos / fe_signed_pages: photos ≤ 20 MB. */
export const MAX_PHOTO_BYTES = 20 * MB;
/** fe-files / fe_signed_copies: PDFs ≤ 25 MB (scanned copy, and the compiled copy). */
export const MAX_PDF_BYTES = 25 * MB;
/** compile job (compiled-pdf/build.ts): a JPEG page above 12 MB cannot be embedded. */
export const MAX_PAGE_JPEG_BYTES = 12 * MB;
/** All page photos together must leave room in the 25 MB compiled PDF (page objects, footer text). */
export const PAGES_TOTAL_BUDGET = 23 * MB;
/** Long edge of every card and page photo (the compile job places each photo on an A4 page). */
export const PHOTO_MAX_EDGE = 2048;

// ------------------------------------------------------------------ keys

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;

function check(userId: string, sha256: string, copyId?: string): void {
  if (!UUID.test(userId)) throw new Error('bad user id');
  if (!SHA.test(sha256)) throw new Error('bad sha256');
  if (copyId !== undefined && !UUID.test(copyId)) throw new Error('bad copy id');
}

/** people/{uid}/id/{kind}-{sha}.jpg */
export function cardPhotoKey(userId: string, kind: CardKind, sha256: string): string {
  check(userId, sha256);
  return `people/${userId}/id/${kind}-${sha256}.jpg`;
}

/** people/{uid}/signed/{copy_id}/page-{k}-{sha}.jpg (k = 1..60, no leading zero) */
export function signedPageKey(userId: string, copyId: string, pageNo: number, sha256: string): string {
  check(userId, sha256, copyId);
  if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > 60) throw new Error('bad page number');
  return `people/${userId}/signed/${copyId}/page-${pageNo}-${sha256}.jpg`;
}

/** people/{uid}/signed/{copy_id}/{sha}.pdf (a scanned copy) */
export function signedPdfKey(userId: string, copyId: string, sha256: string): string {
  check(userId, sha256, copyId);
  return `people/${userId}/signed/${copyId}/${sha256}.pdf`;
}

// ------------------------------------------------------------------ guards

export type Guard = { ok: true } | { ok: false; message: string };

const sizeOk = (n: number) => Number.isInteger(n) && n > 0;

/** A prepared card photo (always JPEG from the app). */
export function checkCardPhoto(mime: string, size: number): Guard {
  if (mime !== 'image/jpeg') return { ok: false, message: 'This photo could not be prepared. Please take it again.' };
  if (!sizeOk(size)) return { ok: false, message: 'This photo is empty. Please take it again.' };
  if (size > MAX_PHOTO_BYTES) return { ok: false, message: 'This photo is too large. Please take it again.' };
  return { ok: true };
}

/** A prepared page photo: JPEG, ≤ 12 MB so the compile job can embed it. */
export function checkPagePhoto(mime: string, size: number): Guard {
  if (mime !== 'image/jpeg') return { ok: false, message: 'This page could not be prepared. Please take it again.' };
  if (!sizeOk(size)) return { ok: false, message: 'This page photo is empty. Please take it again.' };
  if (size > MAX_PAGE_JPEG_BYTES) return { ok: false, message: 'This page photo is too large. Please take it again.' };
  return { ok: true };
}

/** All pages together fit the compiled PDF. */
export function checkPagesTotal(sizes: readonly number[]): Guard {
  const total = sizes.reduce((s, n) => s + n, 0);
  return total <= PAGES_TOTAL_BUDGET
    ? { ok: true }
    : { ok: false, message: 'The page photos are too large together. Retake them in good light, holding the phone still.' };
}

/** A picked scan: a PDF of at most 25 MB. */
export function checkScannedPdf(mime: string | null | undefined, name: string | null | undefined, size: number | null | undefined): Guard {
  const m = (mime ?? '').split(';')[0]!.trim().toLowerCase();
  const isPdf = m === 'application/pdf' || ((m === '' || m === 'application/octet-stream') && /\.pdf$/i.test(name ?? ''));
  if (!isPdf) return { ok: false, message: 'Choose a PDF file.' };
  if (typeof size === 'number' && size <= 0) return { ok: false, message: 'This file is empty. Choose another scan.' };
  if (typeof size === 'number' && size > MAX_PDF_BYTES) {
    return { ok: false, message: 'This PDF is larger than 25 MB. Scan it again at a lower quality, or photograph the pages instead.' };
  }
  return { ok: true };
}

// ------------------------------------------------------------------ JPEG plan

export interface JpegPass {
  maxEdge: number;
  quality: number;
}

/** Card photos: text must stay readable for the office and for device OCR. */
export const CARD_PASSES: readonly JpegPass[] = [
  { maxEdge: PHOTO_MAX_EDGE, quality: 0.85 },
  { maxEdge: PHOTO_MAX_EDGE, quality: 0.7 },
  { maxEdge: 1600, quality: 0.7 },
];
export const CARD_TARGET_BYTES = 3 * MB;

/** Page photos: stepped down until a page fits its share of the compiled PDF. */
export const PAGE_PASSES: readonly JpegPass[] = [
  { maxEdge: PHOTO_MAX_EDGE, quality: 0.75 },
  { maxEdge: PHOTO_MAX_EDGE, quality: 0.6 },
  { maxEdge: 1600, quality: 0.55 },
  { maxEdge: 1280, quality: 0.5 },
];

/** Share of the PDF budget for one page of an N-page agreement: 0.35–2 MB. */
export function pageBudgetBytes(totalPages: number): number {
  const n = Math.max(1, Math.floor(totalPages) || 1);
  return Math.max(Math.floor(0.35 * MB), Math.min(2 * MB, Math.floor(PAGES_TOTAL_BUDGET / n)));
}

/** Resize keeping the aspect ratio; null when already small enough (never enlarges). */
export function resizeTo(width: number, height: number, maxEdge: number): { width: number } | { height: number } | null {
  if (!(width > 0 && height > 0)) return { width: maxEdge };
  if (Math.max(width, height) <= maxEdge) return null;
  return width >= height ? { width: maxEdge } : { height: maxEdge };
}

/** Next pass after a result of `size` bytes from pass `index`, or null to keep it (fits, or no smaller pass left). */
export function nextJpegPass(passes: readonly JpegPass[], index: number, size: number, budget: number): number | null {
  if (size <= budget) return null;
  return index + 1 < passes.length ? index + 1 : null;
}

// ------------------------------------------------------------------ page code (footer) from device OCR

/**
 * The page footer reads `Toyam · Agreement A-<ref>-v<n> · <8 hex> · page k of N` (docs/22 "Page code"). Best effort:
 * the line of the OCR text that looks like it (OCR may read "·" as "-" or "."), lowest on the page first; null when
 * none. Advice for the reviewer only, never a block.
 */
export function readPageCode(lines: readonly string[]): string | null {
  const agreement = /agreement\s*a\s*-?\s*[a-z0-9]+\s*-\s*v\s*\d+/i;
  const pageOf = /page\s*\d+\s*(of|\/)\s*\d+/i;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = clean(lines[i] ?? '');
    if (l && (agreement.test(l) || (pageOf.test(l) && /toyam|[0-9a-f]{8}/i.test(l)))) return l.slice(0, 200);
  }
  return null;
}

function clean(s: string): string {
  // no control characters (record_fe_signed_page refuses them); one line
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}
