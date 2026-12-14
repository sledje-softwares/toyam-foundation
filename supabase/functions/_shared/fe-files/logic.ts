// Pure logic of the `fe-files` function (D85, docs/22 "Build contract"): the R2 key layout of a field operator's
// own files (`people/{uid}/…`), request validation for `upload` / `view`, the type / size rules and DB error mapping.
// No I/O, no npm imports: runs in Deno and in Node's type stripping (services/intake/test/fe-files.test.ts).
// Also used by the `fe_signed_copy` compile job (services/pipeline/src/fe-signed-copy/) to check page keys.
import { normaliseMime } from '../evidence-upload/logic.ts';

export type ErrorCode =
  | 'method_not_allowed'
  | 'unauthorized'
  | 'invalid_body'
  | 'invalid_input'
  | 'unsupported_type'
  | 'file_too_large'
  | 'forbidden'
  | 'not_found'
  | 'no_file'
  | 'conflict'
  | 'unavailable'
  | 'rate_limited'
  | 'storage_not_configured'
  | 'upstream_error'
  | 'internal';

export interface Failure {
  status: number;
  error: { code: ErrorCode; message: string; field?: string };
  retryAfter?: number;
}
export function fail(status: number, code: ErrorCode, message: string, field?: string): Failure {
  return { status, error: field ? { code, message, field } : { code, message } };
}

const MB = 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Key layout (bucket toyam-evidence; the database checks the same layout in fe_upload_allowed / record_*)
//   card photo          people/{uid}/id/{kind}-{sha}.{jpg|png}           kind = aadhaar_front | aadhaar_back | pan
//   generated agreement people/{uid}/agreement/{sha}.pdf
//   signed page photo   people/{uid}/signed/{copy_id}/page-{k}-{sha}.{jpg|png}   k = 1..60
//   signed copy PDF     people/{uid}/signed/{copy_id}/{sha}.pdf           (scan, office upload or compiled)
// Strict: lower-case UUIDs and hex only, fixed names, so no traversal (`..`, `//`, `%2e`) or other object can be named.
// ---------------------------------------------------------------------------------------------
export type IdKind = 'aadhaar_front' | 'aadhaar_back' | 'pan';
export const ID_KINDS: readonly IdKind[] = ['aadhaar_front', 'aadhaar_back', 'pan'];
export type FeExt = 'jpg' | 'png' | 'pdf';
export const MAX_SIGNED_PAGES = 60;
export const MAX_KEY_CHARS = 200;

export type FeKey =
  | { area: 'id'; userId: string; kind: IdKind; sha256: string; ext: 'jpg' | 'png' }
  | { area: 'agreement'; userId: string; sha256: string; ext: 'pdf' }
  | { area: 'signed_page'; userId: string; copyId: string; pageNo: number; sha256: string; ext: 'jpg' | 'png' }
  | { area: 'signed_pdf'; userId: string; copyId: string; sha256: string; ext: 'pdf' };

const U = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const H = '[0-9a-f]{64}';
const ID_KEY = new RegExp(`^people/(${U})/id/(aadhaar_front|aadhaar_back|pan)-(${H})\\.(jpg|png)$`);
const AGREEMENT_KEY = new RegExp(`^people/(${U})/agreement/(${H})\\.pdf$`);
const PAGE_KEY = new RegExp(`^people/(${U})/signed/(${U})/page-([1-9]|[1-5][0-9]|60)-(${H})\\.(jpg|png)$`);
const SIGNED_PDF_KEY = new RegExp(`^people/(${U})/signed/(${U})/(${H})\\.pdf$`);

/** The parts of a `people/…` key, or null when it does not follow the layout exactly. */
export function parseFeKey(key: unknown): FeKey | null {
  if (typeof key !== 'string' || key.length > MAX_KEY_CHARS) return null;
  let m = ID_KEY.exec(key);
  if (m) return { area: 'id', userId: m[1], kind: m[2] as IdKind, sha256: m[3], ext: m[4] as 'jpg' | 'png' };
  m = AGREEMENT_KEY.exec(key);
  if (m) return { area: 'agreement', userId: m[1], sha256: m[2], ext: 'pdf' };
  m = PAGE_KEY.exec(key);
  if (m) return { area: 'signed_page', userId: m[1], copyId: m[2], pageNo: Number(m[3]), sha256: m[4], ext: m[5] as 'jpg' | 'png' };
  m = SIGNED_PDF_KEY.exec(key);
  if (m) return { area: 'signed_pdf', userId: m[1], copyId: m[2], sha256: m[3], ext: 'pdf' };
  return null;
}

/** Key builders (the field app and the web build the same strings; the database checks them). */
export function idPhotoKey(userId: string, kind: IdKind, sha256: string, ext: 'jpg' | 'png'): string {
  return `people/${userId}/id/${kind}-${sha256}.${ext}`;
}
export function agreementKey(userId: string, sha256: string): string {
  return `people/${userId}/agreement/${sha256}.pdf`;
}
export function signedPageKey(userId: string, copyId: string, pageNo: number, sha256: string, ext: 'jpg' | 'png'): string {
  return `people/${userId}/signed/${copyId}/page-${pageNo}-${sha256}.${ext}`;
}
export function signedPdfKey(userId: string, copyId: string, sha256: string): string {
  return `people/${userId}/signed/${copyId}/${sha256}.pdf`;
}

/** Extension → the one type it may carry. */
export const EXT_MIME: Readonly<Record<FeExt, string>> = { jpg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' };
/** Allowed types and their caps (bytes): photos ≤ 20 MB, PDFs ≤ 25 MB (as evidence-upload). */
export const FE_MAX_BYTES: Readonly<Record<string, number>> = { 'image/jpeg': 20 * MB, 'image/png': 20 * MB, 'application/pdf': 25 * MB };

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------
export type ViewKind = 'id_photo' | 'agreement' | 'signed_copy' | 'signed_page';
export const VIEW_KINDS: readonly ViewKind[] = ['id_photo', 'agreement', 'signed_copy', 'signed_page'];
/** Which key area a row of each view kind must point at. */
export const VIEW_KIND_AREA: Readonly<Record<ViewKind, FeKey['area']>> = {
  id_photo: 'id', agreement: 'agreement', signed_copy: 'signed_pdf', signed_page: 'signed_page',
};

export interface UploadRequest {
  action: 'upload';
  r2_key: string;
  key: FeKey;
  mime: string;
  size_bytes: number;
  sha256: string;
}
export interface ViewRequest {
  action: 'view';
  kind: ViewKind;
  id: string;
  download: boolean;
}
export type FeRequest = UploadRequest | ViewRequest;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;

type Parsed = { ok: true; value: FeRequest } | { ok: false; failure: Failure };
const bad = (field: string, message: string, status = 400, code: ErrorCode = 'invalid_input'): Parsed => ({
  ok: false, failure: fail(status, code, message, field),
});

export function parseRequest(body: unknown): Parsed {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, failure: fail(400, 'invalid_body', 'Send a JSON object.') };
  }
  const b = body as Record<string, unknown>;
  if (b.action === 'upload') return parseUpload(b);
  if (b.action === 'view') return parseView(b);
  return bad('action', 'action must be "upload" or "view".');
}

function parseUpload(b: Record<string, unknown>): Parsed {
  const key = parseFeKey(b.r2_key);
  if (!key) return bad('r2_key', 'r2_key does not follow the file layout people/{user}/….');
  if (typeof b.sha256 !== 'string' || !HEX64.test(b.sha256)) return bad('sha256', 'sha256 must be 64 lower-case hex characters.');
  if (typeof b.mime !== 'string') return bad('mime', 'mime is required.');
  const mime = normaliseMime(b.mime);
  if (!Object.prototype.hasOwnProperty.call(FE_MAX_BYTES, mime)) {
    return bad('mime', 'Only JPEG and PNG photos and PDF files can be uploaded.', 400, 'unsupported_type');
  }
  if (EXT_MIME[key.ext] !== mime) return bad('mime', `A .${key.ext} file must be sent as ${EXT_MIME[key.ext]}.`);
  const size = b.size_bytes;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
    return bad('size_bytes', 'size_bytes must be a positive whole number of bytes.');
  }
  if (size > FE_MAX_BYTES[mime]) {
    return bad('size_bytes', `This file is larger than ${FE_MAX_BYTES[mime] / MB} MB.`, 413, 'file_too_large');
  }
  if (key.sha256 !== b.sha256) return bad('sha256', 'sha256 does not match the hash in r2_key.');
  return { ok: true, value: { action: 'upload', r2_key: b.r2_key as string, key, mime, size_bytes: size, sha256: b.sha256 } };
}

function parseView(b: Record<string, unknown>): Parsed {
  if (typeof b.kind !== 'string' || !(VIEW_KINDS as readonly string[]).includes(b.kind)) {
    return bad('kind', 'kind must be "id_photo", "agreement", "signed_copy" or "signed_page".');
  }
  if (typeof b.id !== 'string' || !UUID.test(b.id)) return bad('id', 'id must be a UUID.');
  if (b.download !== undefined && b.download !== null && typeof b.download !== 'boolean') return bad('download', 'download must be true or false.');
  return { ok: true, value: { action: 'view', kind: b.kind as ViewKind, id: b.id.toLowerCase(), download: b.download === true } };
}

/**
 * Areas only the field operator writes for themself (card photos, signed page photos): a key under another user's
 * prefix is refused before the database is asked. Agreement PDFs (reviewer) and signed copy PDFs (FE scan or office
 * upload) go to the database's fe_upload_allowed, which knows the caller's role.
 */
export function ownPrefixOnly(key: FeKey): boolean {
  return key.area === 'id' || key.area === 'signed_page';
}

/** Download name when the row has none: `aadhaar_front.jpg`, `agreement.pdf`, `signed-copy.pdf`, `page-3.jpg`. */
export function fallbackFileName(key: FeKey): string {
  switch (key.area) {
    case 'id': return `${key.kind}.${key.ext}`;
    case 'agreement': return 'agreement.pdf';
    case 'signed_pdf': return 'signed-copy.pdf';
    case 'signed_page': return `page-${key.pageNo}.${key.ext}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Limits and errors
// ---------------------------------------------------------------------------------------------
export const MAX_BODY_CHARS = 4_000;
/** Per user per isolate, sliding minute (best effort, like evidence-view): every authenticated request counts as one. */
export const FE_FILES_LIMITS = { calls: 60, ids: 60 } as const;

export interface DbErrorLike {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
}
export function mapDbError(e: DbErrorLike): Failure {
  if (e.code === 'PGRST301' || e.code === 'PGRST302' || e.code === 'PGRST303') return fail(401, 'unauthorized', 'Sign in again.');
  if (e.code === '42501') return fail(403, 'forbidden', 'You cannot use this file.');
  if (e.code === '22023' || e.code === '22P02') return fail(400, 'invalid_input', (e.message || 'Invalid input.').slice(0, 200));
  // Piece A raises state errors as 55000 and missing rows as P0002, with a machine code (e.g. photo_not_needed) in HINT.
  if (e.code === 'P0002') return fail(404, 'not_found', 'Not found.');
  if (e.code === '55000' || e.code === '23505') {
    const hint = typeof e.hint === 'string' && /^[a-z_]{3,40}$/.test(e.hint) ? e.hint : null;
    return fail(409, 'conflict', hint ?? 'This cannot be done now.');
  }
  return fail(502, 'upstream_error', 'Something went wrong. Try again later.');
}
