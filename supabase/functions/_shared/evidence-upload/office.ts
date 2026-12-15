// Case scope of `evidence-upload` (D92): presigned R2 PUTs for files office staff add from their computer.
// No task: the originals go to cases/{case_id}/files/{sha256}.{ext}, and the JPEG copies the browser made of a photo
// (512 / 1024 px) or the poster frame of a video (512 px) travel in the same request, because post_office_files()
// records files and copies together. The database decides who may upload (office_upload_target, caller's JWT).
// Pure: no npm imports; runs in Deno, Node's type stripping and the browser bundle (the web shares the type list).
import { checkUploadFile, type ErrorCode, type Failure, fail, MAX_BYTES, MAX_DERIVATIVE_BYTES, MAX_FILES, MIME_EXT, normaliseMime, VIDEO_FRAME_WIDTH } from './logic.ts';

/**
 * Types office staff may add: the field list plus Word and Excel. Kept apart from MIME_EXT on purpose: that list is also
 * what evidence-view opens inside a page, and Office files are only ever downloaded. Same list in
 * private.office_file_type() (migration 20261216100000).
 */
export const OFFICE_MIME_EXT: Readonly<Record<string, string>> = {
  ...MIME_EXT,
  'application/msword': 'doc',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};
/** Copy widths per original: a photo's two copies, a video's poster frame. */
export function officeCopyWidths(mime: string): readonly number[] {
  return mime.startsWith('image/') ? [512, 1024] : mime.startsWith('video/') ? [VIDEO_FRAME_WIDTH] : [];
}

export interface OfficeCopy { width: number; sha256: string; size: number }
export interface OfficeFile { sha256: string; size: number; mime: string; ext: string; copies: OfficeCopy[] }
export interface OfficeRequest { case_id: string; files: OfficeFile[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
const MB = 1024 * 1024;
type Parsed = { ok: true; value: OfficeRequest } | { ok: false; failure: Failure };
const bad = (field: string, message: string, status = 400, code: ErrorCode = 'invalid_input'): Parsed => ({
  ok: false,
  failure: fail(status, code, message, field),
});

/** Is this body a case-scope request? (`scope: "case"`; everything else is the field app's task request.) */
export function isOfficeRequest(body: unknown): boolean {
  return typeof body === 'object' && body !== null && !Array.isArray(body) && (body as Record<string, unknown>).scope === 'case';
}

/** Type and size of one office file; the Word / Excel types share the document cap. */
export function checkOfficeFile(at: string, rawMime: unknown, size: unknown): ReturnType<typeof checkUploadFile> {
  const mime = typeof rawMime === 'string' ? normaliseMime(rawMime) : '';
  const extra = Object.prototype.hasOwnProperty.call(OFFICE_MIME_EXT, mime) && !Object.prototype.hasOwnProperty.call(MIME_EXT, mime);
  if (!extra) return checkUploadFile(at, rawMime, size);
  // same rules as a PDF (same family and cap), reported with the file's own type
  const r = checkUploadFile(at, 'application/pdf', size);
  return r.ok ? { ...r, mime, ext: OFFICE_MIME_EXT[mime] } : r;
}
export const DOCUMENT_MAX_BYTES = MAX_BYTES.application;

export function parseOfficeRequest(body: unknown): Parsed {
  const b = body as Record<string, unknown>;
  if (typeof b.case_id !== 'string' || !UUID.test(b.case_id)) return bad('case_id', 'case_id must be a UUID.');
  if (!Array.isArray(b.files) || b.files.length < 1 || b.files.length > MAX_FILES) return bad('files', `files must hold 1-${MAX_FILES} entries.`);
  const files: OfficeFile[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < b.files.length; i++) {
    const f = b.files[i] as Record<string, unknown>;
    const at = `files[${i}]`;
    if (typeof f !== 'object' || f === null || Array.isArray(f)) return bad(at, 'Each file must be an object.');
    if (typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) return bad(`${at}.sha256`, 'sha256 must be 64 lower-case hex characters.');
    if (seen.has(f.sha256)) return bad(`${at}.sha256`, 'The same file is listed twice.');
    seen.add(f.sha256);
    const chk = checkOfficeFile(at, f.mime, f.size);
    if (!chk.ok) return bad(chk.field, chk.message, chk.status, chk.code);
    const raw = f.copies === undefined ? [] : f.copies;
    const allowed = officeCopyWidths(chk.mime);
    if (!Array.isArray(raw) || raw.length > allowed.length) return bad(`${at}.copies`, `This file takes at most ${allowed.length} copies.`);
    const copies: OfficeCopy[] = [];
    for (let j = 0; j < raw.length; j++) {
      const c = raw[j] as Record<string, unknown>;
      const cat = `${at}.copies[${j}]`;
      if (typeof c !== 'object' || c === null || Array.isArray(c)) return bad(cat, 'Each copy must be an object.');
      if (typeof c.width !== 'number' || !allowed.includes(c.width) || copies.some((x) => x.width === c.width)) {
        return bad(`${cat}.width`, `width must be ${allowed.join(' or ')}, each once.`);
      }
      if (typeof c.sha256 !== 'string' || !HEX64.test(c.sha256)) return bad(`${cat}.sha256`, 'sha256 must be 64 lower-case hex characters.');
      if (typeof c.size !== 'number' || !Number.isSafeInteger(c.size) || c.size <= 0) return bad(`${cat}.size`, 'size must be a positive whole number of bytes.');
      if (c.size > MAX_DERIVATIVE_BYTES) return bad(`${cat}.size`, `A copy is larger than ${MAX_DERIVATIVE_BYTES / MB} MB.`, 413, 'file_too_large');
      copies.push({ width: c.width, sha256: c.sha256, size: c.size });
    }
    files.push({ sha256: f.sha256, size: chk.size, mime: chk.mime, ext: chk.ext, copies });
  }
  return { ok: true, value: { case_id: b.case_id.toLowerCase(), files } };
}
