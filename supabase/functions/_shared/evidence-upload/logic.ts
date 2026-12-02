// Pure logic of the `evidence-upload` function (build plan 1.4): request validation, per-type size
// caps, the mime allow-list and DB error mapping. No I/O, no npm imports: runs in Deno and in Node's
// type stripping (services/intake/test/evidence-upload.test.ts).

export type ErrorCode =
  | 'method_not_allowed'
  | 'unauthorized'
  | 'invalid_body'
  | 'invalid_input'
  | 'unsupported_type'
  | 'file_too_large'
  | 'upload_window_closed'
  | 'forbidden'
  | 'storage_not_configured'
  | 'upstream_error'
  | 'internal';

export interface Failure {
  status: number;
  error: { code: ErrorCode; message: string; field?: string };
}
export function fail(status: number, code: ErrorCode, message: string, field?: string): Failure {
  return { status, error: field ? { code, message, field } : { code, message } };
}

const MB = 1024 * 1024;

/**
 * Allowed types → object extension. Photos arrive compressed (~0.5–1 MB, docs/11); gallery / shared
 * images may be larger; video and audio are the share-target types of docs/11.
 */
export const MIME_EXT: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/amr': 'amr',
  'audio/3gpp': '3gp',
  'audio/webm': 'webm',
};

/** Largest accepted file per type family (bytes). */
export const MAX_BYTES = { image: 20 * MB, application: 25 * MB, audio: 50 * MB, video: 300 * MB } as const;

export function maxBytesFor(mime: string): number {
  const family = mime.split('/')[0] as keyof typeof MAX_BYTES;
  return MAX_BYTES[family] ?? 0;
}

/** Lower-case, parameters dropped ("audio/mp4; codecs=aac" → "audio/mp4"). */
export function normaliseMime(v: string): string {
  return v.split(';')[0].trim().toLowerCase();
}

/**
 * One file's type and size against the allow-list and the per-type cap (shared with field-drain, SEC-EF-1).
 * Returns the normalised type and the object extension taken from the allow-list (never from the client).
 */
export type FileCheck =
  | { ok: true; mime: string; ext: string; size: number }
  | { ok: false; status: 400 | 413; code: 'invalid_input' | 'unsupported_type' | 'file_too_large'; message: string; field: string };
export function checkUploadFile(at: string, rawMime: unknown, size: unknown): FileCheck {
  if (typeof rawMime !== 'string') return { ok: false, status: 400, code: 'invalid_input', message: 'mime is required.', field: `${at}.mime` };
  const mime = normaliseMime(rawMime);
  const ext = Object.prototype.hasOwnProperty.call(MIME_EXT, mime) ? MIME_EXT[mime] : undefined;
  if (!ext) return { ok: false, status: 400, code: 'unsupported_type', message: 'This file type cannot be uploaded.', field: `${at}.mime` };
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
    return { ok: false, status: 400, code: 'invalid_input', message: 'size must be a positive whole number of bytes.', field: `${at}.size` };
  }
  if (size > maxBytesFor(mime)) {
    return { ok: false, status: 413, code: 'file_too_large', message: `This file is larger than ${maxBytesFor(mime) / MB} MB.`, field: `${at}.size` };
  }
  return { ok: true, mime, ext, size };
}

/**
 * The bearer token of a request that claims to be a signed-in user, or null (SEC-EF-4): missing or
 * malformed header, the project's public anon / publishable key, or a JWT whose (unverified) payload is
 * not an `authenticated` user token. A cheap pre-check before any parsing; auth.getUser still decides.
 */
export function userBearer(authorization: string | null | undefined, publicKeys: readonly (string | undefined)[]): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
  if (!m) return null;
  const token = m[1];
  if (publicKeys.some((k) => !!k && k === token)) return null;
  if (token.startsWith('sb_publishable_') || token.startsWith('sb_secret_')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as Record<string, unknown>;
    if (payload.role !== 'authenticated' || typeof payload.sub !== 'string' || payload.sub === '') return null;
  } catch {
    return null;
  }
  return token;
}

export interface UploadFile {
  sha256: string;
  size: number;
  mime: string;
  ext: string;
  device_captured_at: string;
}
/** Long edge of a copy: 512 / 1024 since D73; 384 / 1600 from APKs before D73 (still accepted). */
export type DerivativeWidth = 384 | 512 | 1024 | 1600;
/** A shrunk JPEG copy of an image the same user uploaded (D51, D73), or a video's poster frame (width 512, D74). */
export interface DerivativeFile {
  original_sha256: string;
  width: DerivativeWidth;
  sha256: string;
  size: number;
}
export const DERIVATIVE_WIDTHS: readonly number[] = [384, 512, 1024, 1600];
/** D74: a video gets one poster frame (JPEG, long edge ≤ 512), recorded as its 512 px copy; no other width. */
export const VIDEO_FRAME_WIDTH = 512;

/**
 * What `device_derivative_target` says about one original: the widths already recorded and the widths a copy may
 * have. Its `originals` map holds, per usable original, either a plain list of recorded widths (a photo; the answer
 * before D74) or `{ evidence_type, widths }` (D74: photos and videos). A photo takes every copy width, a video only
 * its 512 px frame; anything else (missing, another type, malformed) is null: the copy is skipped.
 */
export function copyRule(entry: unknown): { recorded: number[]; accepts: readonly number[] } | null {
  const widths = (v: unknown): number[] | null => (Array.isArray(v) && v.every((w) => typeof w === 'number') ? (v as number[]) : null);
  if (Array.isArray(entry)) {
    const w = widths(entry);
    return w ? { recorded: w, accepts: DERIVATIVE_WIDTHS } : null;
  }
  if (typeof entry !== 'object' || entry === null) return null;
  const e = entry as Record<string, unknown>;
  const recorded = widths(e.widths ?? []);
  if (!recorded) return null;
  const type = e.evidence_type ?? e.type;
  if (type === 'photo') return { recorded, accepts: DERIVATIVE_WIDTHS };
  if (type === 'video') return { recorded, accepts: [VIDEO_FRAME_WIDTH] };
  return null;
}
export const MAX_DERIVATIVES = 60;
/** Largest accepted copy (a 1600 px JPEG at quality 0.8 is well below this). */
export const MAX_DERIVATIVE_BYTES = 3 * MB;

export interface UploadRequest {
  task_id: string;
  case_id: string;
  files: UploadFile[];
  derivatives: DerivativeFile[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;
export const MAX_FILES = 30;

type Parsed = { ok: true; value: UploadRequest } | { ok: false; failure: Failure };
const bad = (field: string, message: string, status = 400, code: ErrorCode = 'invalid_input'): Parsed => ({
  ok: false,
  failure: fail(status, code, message, field),
});

export function parseRequest(body: unknown): Parsed {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, failure: fail(400, 'invalid_body', 'Send a JSON object.') };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.task_id !== 'string' || !UUID.test(b.task_id)) return bad('task_id', 'task_id must be a UUID.');
  if (typeof b.case_id !== 'string' || !UUID.test(b.case_id)) return bad('case_id', 'case_id must be a UUID.');
  const rawDerivs = b.derivatives === undefined ? [] : b.derivatives;
  if (!Array.isArray(rawDerivs) || rawDerivs.length > MAX_DERIVATIVES) {
    return bad('derivatives', `derivatives must hold 0-${MAX_DERIVATIVES} entries.`);
  }
  // files may be empty only when copies are sent on their own (after the message is posted)
  const minFiles = rawDerivs.length > 0 ? 0 : 1;
  if (!Array.isArray(b.files) || b.files.length < minFiles || b.files.length > MAX_FILES) {
    return bad('files', `files must hold ${minFiles}-${MAX_FILES} entries.`);
  }
  if (rawDerivs.length > 0 && b.files.length > 0) {
    return bad('derivatives', 'Send copies in their own request, after the files.');
  }
  const files: UploadFile[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < b.files.length; i++) {
    const f = b.files[i] as Record<string, unknown>;
    const at = `files[${i}]`;
    if (typeof f !== 'object' || f === null || Array.isArray(f)) return bad(at, 'Each file must be an object.');
    if (typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) return bad(`${at}.sha256`, 'sha256 must be 64 lower-case hex characters.');
    if (seen.has(f.sha256)) return bad(`${at}.sha256`, 'The same file is listed twice.');
    seen.add(f.sha256);
    const chk = checkUploadFile(at, f.mime, f.size);
    if (!chk.ok) return bad(chk.field, chk.message, chk.status, chk.code);
    const { mime, ext } = chk;
    const t = f.device_captured_at;
    if (typeof t !== 'string' || !ISO.test(t) || Number.isNaN(Date.parse(t))) {
      return bad(`${at}.device_captured_at`, 'device_captured_at must be an ISO 8601 time.');
    }
    files.push({ sha256: f.sha256, size: chk.size, mime, ext, device_captured_at: t });
  }
  const derivatives: DerivativeFile[] = [];
  const seenD = new Set<string>();
  const originals = new Set<string>();
  for (let i = 0; i < rawDerivs.length; i++) {
    const d = rawDerivs[i] as Record<string, unknown>;
    const at = `derivatives[${i}]`;
    if (typeof d !== 'object' || d === null || Array.isArray(d)) return bad(at, 'Each copy must be an object.');
    if (typeof d.original_sha256 !== 'string' || !HEX64.test(d.original_sha256)) {
      return bad(`${at}.original_sha256`, 'original_sha256 must be 64 lower-case hex characters.');
    }
    if (typeof d.width !== 'number' || !DERIVATIVE_WIDTHS.includes(d.width)) return bad(`${at}.width`, 'width must be 384, 512, 1024 or 1600.');
    if (typeof d.sha256 !== 'string' || !HEX64.test(d.sha256)) return bad(`${at}.sha256`, 'sha256 must be 64 lower-case hex characters.');
    if (typeof d.size !== 'number' || !Number.isInteger(d.size) || d.size <= 0) {
      return bad(`${at}.size`, 'size must be a positive whole number of bytes.');
    }
    if (d.size > MAX_DERIVATIVE_BYTES) {
      return bad(`${at}.size`, `A copy is larger than ${MAX_DERIVATIVE_BYTES / MB} MB.`, 413, 'file_too_large');
    }
    const key = `${d.original_sha256}/${d.width}`;
    if (seenD.has(key)) return bad(at, 'The same copy is listed twice.');
    seenD.add(key);
    originals.add(d.original_sha256);
    derivatives.push({ original_sha256: d.original_sha256, width: d.width as DerivativeWidth, sha256: d.sha256, size: d.size });
  }
  if (originals.size > MAX_FILES) return bad('derivatives', `Copies of at most ${MAX_FILES} photos per request.`);
  return { ok: true, value: { task_id: b.task_id.toLowerCase(), case_id: b.case_id.toLowerCase(), files, derivatives } };
}

/** PostgREST error from an rpc call made with the caller's JWT. */
export interface DbErrorLike {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
}

export function mapDbError(e: DbErrorLike): Failure {
  if (e.code === 'PGRST301' || e.code === 'PGRST302' || e.code === 'PGRST303') {
    return fail(401, 'unauthorized', 'Sign in again.');
  }
  if (e.hint === 'upload_window_closed') {
    return fail(403, 'upload_window_closed', 'These files were taken after access ended and cannot be sent.');
  }
  if (e.code === '42501') return fail(403, 'forbidden', 'You cannot send files on this task.');
  if (e.code === '22023' || e.code === '22P02' || e.code === '22007') return fail(400, 'invalid_input', e.message ?? 'Invalid input.');
  return fail(502, 'upstream_error', 'Something went wrong. Try again later.');
}
