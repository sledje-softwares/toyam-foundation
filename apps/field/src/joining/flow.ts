// D85 send flows (pure with injected server; tested in joining.test.ts). Online only, never through the case outbox.
// Every job remembers how far it got, and every step is idempotent on the server, so a retry after a dropped signal
// resumes where it stopped and never makes a second row:
//   card:   presign → PUT → record_fe_id_photo (client_photo_id) → record_fe_id_ocr (once; best effort)
//   pages:  start_fe_signed_copy (client_copy_id = copy id) → per page presign → PUT → record_fe_signed_page
//           (same page + hash = same row) → finish_fe_signed_copy (a second finish is a no-op)
//   scan:   start_fe_signed_copy (scanned_pdf) → presign → PUT → finish_fe_signed_copy with the PDF
import { asJoiningError, JoiningError, retryDelayMs } from './errors';
import { cardPhotoKey, signedPageKey, signedPdfKey } from './files';
import type { CardKind } from './types';

export interface PreparedPhoto {
  /** file:// in the app's joining folder (never the gallery) */
  uri: string;
  sha256: string;
  size: number;
  mime: 'image/jpeg';
}

export interface PreparedPdf {
  uri: string;
  sha256: string;
  size: number;
}

/** Device OCR of a card, recorded with record_fe_id_ocr (the office pre-fills details and masks Aadhaar with it). */
export interface CardOcr {
  text: string;
  blocks: unknown[];
  sourceWidth: number | null;
}

export interface JoiningServer {
  /** fe-files `upload`: presigned PUT bound to size, hash and type */
  presign(r2Key: string, mime: string, size: number, sha256: string): Promise<{ url: string; headers: Record<string, string> }>;
  /** PUT the local file with exactly these headers */
  put(url: string, headers: Record<string, string>, uri: string): Promise<void>;
  /** supabase rpc with the FE's session; throws JoiningError */
  rpc(fn: string, args: Record<string, unknown>): Promise<unknown>;
}

// ------------------------------------------------------------------ card photo

export interface CardJob {
  kind: CardKind;
  photo: PreparedPhoto;
  ocr: CardOcr | null;
  clientPhotoId: string;
  uploaded: boolean;
  photoId: string | null;
  ocrDone: boolean;
}

export const newCardJob = (kind: CardKind, photo: PreparedPhoto, ocr: CardOcr | null, clientPhotoId: string): CardJob =>
  ({ kind, photo, ocr, clientPhotoId, uploaded: false, photoId: null, ocrDone: ocr === null });

export async function sendCard(s: JoiningServer, userId: string, job: CardJob): Promise<string> {
  const key = cardPhotoKey(userId, job.kind, job.photo.sha256);
  if (!job.uploaded && !job.photoId) {
    const p = await s.presign(key, job.photo.mime, job.photo.size, job.photo.sha256);
    await s.put(p.url, p.headers, job.photo.uri);
    job.uploaded = true;
  }
  if (!job.photoId) {
    const id = await s.rpc('record_fe_id_photo', {
      p_kind: job.kind, p_r2_key: key, p_sha256: job.photo.sha256, p_size_bytes: job.photo.size, p_mime: job.photo.mime,
      p_client_photo_id: job.clientPhotoId,
      // the consent line is on screen above the cards; the server records the time on the FE's first photo
      p_consent: true,
    });
    if (typeof id !== 'string') throw new JoiningError('transient', 'bad_reply', 'The server did not answer. Trying again…');
    job.photoId = id;
  }
  if (!job.ocrDone && job.ocr) {
    try {
      await s.rpc('record_fe_id_ocr', {
        p_photo_id: job.photoId, p_text: job.ocr.text, p_blocks: job.ocr.blocks, p_source_width: job.ocr.sourceWidth,
      });
    } catch (e) {
      // OCR is advice for the office: only a lost signal is worth another try
      if (asJoiningError(e).kind === 'transient') throw e;
    }
    job.ocrDone = true;
  }
  return job.photoId;
}

// ------------------------------------------------------------------ signed pages

export interface PageJob {
  pageNo: number;
  photo: PreparedPhoto;
  codeRead: string | null;
  uploaded: boolean;
  recorded: boolean;
}

export interface PagesJob {
  agreementId: string;
  /** = client_copy_id; part of the R2 keys, so known before the first call */
  copyId: string;
  pages: PageJob[];
  started: boolean;
  finished: boolean;
}

export const newPagesJob = (agreementId: string, copyId: string, pages: { photo: PreparedPhoto; codeRead: string | null }[]): PagesJob => ({
  agreementId, copyId, started: false, finished: false,
  pages: pages.map((p, i) => ({ pageNo: i + 1, photo: p.photo, codeRead: p.codeRead, uploaded: false, recorded: false })),
});

/** Pages recorded so far (for "Sending page k of N"). */
export const pagesDone = (job: PagesJob): number => job.pages.filter((p) => p.recorded).length;

export async function sendPages(s: JoiningServer, userId: string, job: PagesJob, onProgress?: (done: number, total: number) => void): Promise<void> {
  if (!job.started) {
    await s.rpc('start_fe_signed_copy', { p_agreement_id: job.agreementId, p_source: 'page_photos', p_client_copy_id: job.copyId });
    job.started = true;
  }
  onProgress?.(pagesDone(job), job.pages.length);
  for (const page of job.pages) {
    if (page.recorded) continue;
    const key = signedPageKey(userId, job.copyId, page.pageNo, page.photo.sha256);
    if (!page.uploaded) {
      const p = await s.presign(key, page.photo.mime, page.photo.size, page.photo.sha256);
      await s.put(p.url, p.headers, page.photo.uri);
      page.uploaded = true;
    }
    await s.rpc('record_fe_signed_page', {
      p_copy_id: job.copyId, p_page_no: page.pageNo, p_r2_key: key, p_sha256: page.photo.sha256,
      p_size_bytes: page.photo.size, p_mime: page.photo.mime, p_code_read: page.codeRead,
    });
    page.recorded = true;
    onProgress?.(pagesDone(job), job.pages.length);
  }
  if (!job.finished) {
    await s.rpc('finish_fe_signed_copy', { p_copy_id: job.copyId });
    job.finished = true;
  }
}

// ------------------------------------------------------------------ scanned PDF

export interface ScanJob {
  agreementId: string;
  copyId: string;
  pdf: PreparedPdf;
  started: boolean;
  uploaded: boolean;
  finished: boolean;
}

export const newScanJob = (agreementId: string, copyId: string, pdf: PreparedPdf): ScanJob =>
  ({ agreementId, copyId, pdf, started: false, uploaded: false, finished: false });

export async function sendScan(s: JoiningServer, userId: string, job: ScanJob): Promise<void> {
  if (!job.started) {
    await s.rpc('start_fe_signed_copy', { p_agreement_id: job.agreementId, p_source: 'scanned_pdf', p_client_copy_id: job.copyId });
    job.started = true;
  }
  const key = signedPdfKey(userId, job.copyId, job.pdf.sha256);
  if (!job.uploaded) {
    const p = await s.presign(key, 'application/pdf', job.pdf.size, job.pdf.sha256);
    await s.put(p.url, p.headers, job.pdf.uri);
    job.uploaded = true;
  }
  if (!job.finished) {
    await s.rpc('finish_fe_signed_copy', {
      p_copy_id: job.copyId, p_pdf_r2_key: key, p_pdf_sha256: job.pdf.sha256, p_pdf_size_bytes: job.pdf.size,
    });
    job.finished = true;
  }
}

// ------------------------------------------------------------------ retry while the screen is open

export interface RetryOptions {
  /** false once the screen is closed: stop trying */
  isOpen: () => boolean;
  sleep: (ms: number) => Promise<void>;
  /** a transient failure; the next try comes after `delayMs` */
  onRetry?: (e: JoiningError, attempt: number, delayMs: number) => void;
}

/** Runs `fn` until it succeeds, fails for good, or the screen closes (then the last error is thrown). */
export async function runWithRetry<T>(fn: () => Promise<T>, o: RetryOptions): Promise<T> {
  for (let attempt = 0; ; ) {
    try {
      return await fn();
    } catch (e) {
      const err = asJoiningError(e);
      if (err.kind !== 'transient' || !o.isOpen()) throw err;
      attempt += 1;
      const delay = retryDelayMs(attempt);
      o.onRetry?.(err, attempt, delay);
      await o.sleep(delay);
      if (!o.isOpen()) throw err;
    }
  }
}
