// Pure logic of the `evidence-view` function: request validation, file names, content disposition,
// which types may open inline, the R2 read config and a per-user rate limit. No I/O, no npm imports:
// runs in Deno and in Node's type stripping (services/intake/test/evidence-view.test.ts).
import { MIME_EXT, normaliseMime } from '../evidence-upload/logic.ts';
import { type R2Config, uriEncode } from '../r2/presign.ts';

export type ErrorCode =
  | 'method_not_allowed'
  | 'unauthorized'
  | 'invalid_body'
  | 'invalid_input'
  | 'rate_limited'
  | 'storage_not_configured'
  | 'upstream_error'
  | 'gone'
  | 'internal';

/**
 * Per-file outcome when no link is returned. `not_found` covers "missing" and "not visible to you". `gone`: a
 * recording part whose content was erased after the operator cropped the recording (D86); the row stays as the audit
 * trail, the bytes do not exist any more.
 */
export type FileErrorCode = 'not_found' | 'no_file' | 'archived' | 'gone' | 'unavailable';

export interface Failure {
  status: number;
  error: { code: ErrorCode; message: string; field?: string };
  retryAfter?: number;
}
export function fail(status: number, code: ErrorCode, message: string, field?: string): Failure {
  return { status, error: field ? { code, message, field } : { code, message } };
}

export const MAX_IDS = 50;
/** Link lifetime for both stores (R2 presigned GET and Storage signed URL). */
export const VIEW_EXPIRES_SECONDS = 300;
/** Supabase Storage bucket of evidence rows with storage_backend = 'supabase' (insurer attachments, M3). */
export const SUPABASE_EVIDENCE_BUCKET = 'email-raw';

export type Disposition = 'inline' | 'attachment';
export type FileKind = 'evidence' | 'attachment';
/**
 * Which bytes to serve for `evidence_ids`: the original, or a shrunk JPEG copy the field app made
 * (`evidence_derivatives`; D73: 512 px for thumbnails and labelling, 1024 px for viewers and report photos;
 * APKs before D73 made 384 px and 1600 px copies, which stay valid). Attachment ids are always originals.
 */
export type Variant = 'original' | 'w384' | 'w512' | 'w1024' | 'w1600';
export const VARIANTS: readonly Variant[] = ['original', 'w384', 'w512', 'w1024', 'w1600'];
/** Long-edge pixel width of a copy variant (null for the original). */
export function variantWidth(v: Variant): 384 | 512 | 1024 | 1600 | null {
  return v === 'w384' ? 384 : v === 'w512' ? 512 : v === 'w1024' ? 1024 : v === 'w1600' ? 1600 : null;
}
/** The variant of a copy width, or null when the width is not one of the four. */
export function widthVariant(w: number): Variant | null {
  return w === 384 ? 'w384' : w === 512 ? 'w512' : w === 1024 ? 'w1024' : w === 1600 ? 'w1600' : null;
}
/**
 * Copies tried for a requested variant, in order; the original is served when none of them is recorded. A photo
 * from a pre-D73 APK has 384 / 1600 copies, a newer one 512 / 1024: a small copy stands in for the other small
 * one, a large copy for the other large one.
 */
export function copyFallbacks(v: Variant): Variant[] {
  switch (v) {
    case 'w512': return ['w512', 'w384'];
    case 'w384': return ['w384', 'w512'];
    case 'w1024': return ['w1024', 'w1600'];
    case 'w1600': return ['w1600', 'w1024'];
    default: return [];
  }
}

export interface ViewRequest {
  evidence_ids: string[];
  attachment_ids: string[];
  disposition: Disposition;
  variant: Variant;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Parsed = { ok: true; value: ViewRequest } | { ok: false; failure: Failure };
const bad = (field: string, message: string): Parsed => ({ ok: false, failure: fail(400, 'invalid_input', message, field) });

function ids(v: unknown, field: string): string[] | Parsed {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return bad(field, `${field} must be a list of UUIDs.`);
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (typeof x !== 'string' || !UUID.test(x)) return bad(`${field}[${i}]`, 'Each id must be a UUID.');
    const id = x.toLowerCase();
    if (!out.includes(id)) out.push(id); // repeats are answered once
  }
  return out;
}

export function parseRequest(body: unknown): Parsed {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, failure: fail(400, 'invalid_body', 'Send a JSON object.') };
  }
  const b = body as Record<string, unknown>;
  const ev = ids(b.evidence_ids, 'evidence_ids');
  if (!Array.isArray(ev)) return ev;
  const at = ids(b.attachment_ids, 'attachment_ids');
  if (!Array.isArray(at)) return at;
  const n = ev.length + at.length;
  if (n === 0 || n > MAX_IDS) return bad('evidence_ids', `Send 1-${MAX_IDS} ids (evidence_ids and attachment_ids together).`);
  const d = b.disposition ?? 'inline';
  if (d !== 'inline' && d !== 'attachment') return bad('disposition', 'disposition must be "inline" or "attachment".');
  const v = b.variant ?? 'original';
  if (typeof v !== 'string' || !(VARIANTS as readonly string[]).includes(v)) {
    return bad('variant', 'variant must be "original", "w384", "w512", "w1024" or "w1600".');
  }
  return { ok: true, value: { evidence_ids: ev, attachment_ids: at, disposition: d, variant: v as Variant } };
}

// ---------------------------------------------------------------------------------------------
// Types, names, disposition
// ---------------------------------------------------------------------------------------------
/**
 * Types a browser may render inline. Everything else (HTML, SVG, XML, Office files, archives …) is
 * always served as a download, so a stored file can never run script in a page.
 */
const INLINE_TYPES = new Set<string>([
  ...Object.keys(MIME_EXT),
  'image/gif',
  'text/plain',
]);
export function canInline(mime: string): boolean {
  return INLINE_TYPES.has(mime);
}

/** The type to serve: the database's mime type (normalised) when well formed, else octet-stream. */
export function serveType(mime: string | null | undefined): string {
  const m = normaliseMime(mime ?? '');
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(m) ? m : 'application/octet-stream';
}

/** A file name safe for a Content-Disposition header: no path, no control characters, ≤ 120 chars. */
export function safeFileName(name: string | null | undefined, fallback: string): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  // deno-lint-ignore no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f"]/g, '').replace(/\s+/g, ' ').trim();
  const n = clean && clean !== '.' && clean !== '..' ? clean : fallback;
  return [...n].slice(0, 120).join('');
}

/** `inline|attachment; filename="ascii"; filename*=UTF-8''…` (RFC 6266 / 8187). */
export function contentDisposition(d: Disposition, fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${d}; filename="${ascii}"; filename*=UTF-8''${uriEncode(fileName)}`;
}

/** Extension of a storage key (`…/abc.jpg` → `jpg`), or ''. */
export function keyExt(path: string): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec(path);
  return m ? m[1].toLowerCase() : '';
}

/** R2 evidence keys (docs/05; also enforced by evidence_validate). */
const R2_KEY = /^cases\/([0-9a-f-]{36})\/(tasks\/[0-9a-f-]{36}|files)\/([0-9a-f]{64})\.[a-z0-9]{1,8}$/;
export function isR2EvidenceKey(path: string): boolean {
  return R2_KEY.test(path);
}
/**
 * SEC-API-2: an original's key is signed only when it matches the scheme AND names this row's own case
 * and SHA-256 (both from the database). A row whose storage_path points at another case's object, or at
 * another file of the same case, is not signed, whoever wrote the row.
 */
export function evidenceKeyMatches(path: string, want: { caseId: string; sha256: string | null }): boolean {
  const m = R2_KEY.exec(path);
  if (!m || !want.sha256) return false;
  return m[1] === want.caseId.toLowerCase() && m[3] === want.sha256;
}
/**
 * Keys of shrunk copies (private.derivative_path): derived/{case_id}/{original_sha256}/w{384|512|1024|1600}-{copy_sha256}.jpg.
 * Strict: lower-case hex only, fixed widths, `.jpg` only, so no traversal or other object can be named.
 */
const DERIVED_KEY = /^derived\/([0-9a-f-]{36})\/([0-9a-f]{64})\/w(384|512|1024|1600)-([0-9a-f]{64})\.jpg$/;
export function isDerivedKey(path: string): boolean {
  return DERIVED_KEY.test(path);
}
/**
 * A copy's key is signed only when it matches the scheme AND names exactly this photo: its case id, its
 * original's SHA-256, the requested width and the copy's own recorded SHA-256 (all from the database).
 */
export function derivedKeyMatches(
  path: string,
  want: { caseId: string; originalSha256: string; width: number; copySha256: string },
): boolean {
  const m = DERIVED_KEY.exec(path);
  if (!m) return false;
  return m[1] === want.caseId.toLowerCase() && m[2] === want.originalSha256 && Number(m[3]) === want.width && m[4] === want.copySha256;
}

/** A SHA-256 as stored (64 lower-case hex), or null. */
export function cleanSha256(v: unknown): string | null {
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : null;
}

/** A Storage object path we are willing to sign (no traversal, no leading slash). */
export function isStoragePath(path: string): boolean {
  return path.length > 0 && path.length <= 1024 && !path.startsWith('/') && !path.split('/').includes('..');
}

/**
 * The edge runtime's SUPABASE_URL can be an internal address (locally `http://kong:8000`); with
 * PUBLIC_SUPABASE_URL set, signed Storage links are rewritten to that origin.
 */
export function publicStorageUrl(signed: string, publicBase: string | undefined): string {
  if (!publicBase) return signed;
  try {
    const s = new URL(signed);
    const p = new URL(publicBase);
    return `${p.origin}${s.pathname}${s.search}`;
  } catch {
    return signed;
  }
}

// ---------------------------------------------------------------------------------------------
// R2 read credentials
// ---------------------------------------------------------------------------------------------
/**
 * evidence-view signs GETs. With R2_READ_ACCESS_KEY_ID / R2_READ_SECRET_ACCESS_KEY set it uses that
 * (read-only) token; otherwise the shared R2_ACCESS_KEY_ID pair, which then needs object read too.
 */
export function readViewR2Config(get: (k: string) => string | undefined): R2Config | null {
  const accountId = get('R2_ACCOUNT_ID'), bucket = get('R2_BUCKET');
  const readId = get('R2_READ_ACCESS_KEY_ID'), readSecret = get('R2_READ_SECRET_ACCESS_KEY');
  const accessKeyId = readId && readSecret ? readId : get('R2_ACCESS_KEY_ID');
  const secretAccessKey = readId && readSecret ? readSecret : get('R2_SECRET_ACCESS_KEY');
  return accountId && bucket && accessKeyId && secretAccessKey ? { accountId, bucket, accessKeyId, secretAccessKey } : null;
}

// ---------------------------------------------------------------------------------------------
// Rate limit (best effort, per isolate)
// ---------------------------------------------------------------------------------------------
export interface RateLimit {
  /** null = allowed (and counted); otherwise seconds until the caller may try again. */
  take(uid: string, ids: number, nowMs: number): number | null;
}

/**
 * Sliding one-minute window per user: at most `calls` requests and `ids` file ids. Kept in memory,
 * so it limits a runaway page or script on one isolate; it is not a hard global quota (the links
 * still need RLS-visible rows, and each one lives 5 minutes).
 */
export function createRateLimit(limits: { calls: number; ids: number; windowMs?: number; maxUsers?: number }): RateLimit {
  const windowMs = limits.windowMs ?? 60_000;
  const maxUsers = limits.maxUsers ?? 5_000;
  const seen = new Map<string, { at: number; n: number }[]>();
  return {
    take(uid, n, nowMs) {
      const recent = (seen.get(uid) ?? []).filter((e) => e.at > nowMs - windowMs);
      const used = recent.reduce((s, e) => s + e.n, 0);
      if (recent.length >= limits.calls || used + n > limits.ids) {
        seen.set(uid, recent);
        const oldest = recent.length ? recent[0].at : nowMs;
        return Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      }
      recent.push({ at: nowMs, n });
      seen.delete(uid);
      seen.set(uid, recent); // re-insert: Map order = least recently used first
      if (seen.size > maxUsers) seen.delete(seen.keys().next().value as string);
      return null;
    },
  };
}
export const DEFAULT_LIMITS = { calls: 60, ids: 1_000 } as const;

// ---------------------------------------------------------------------------------------------
// Database errors
// ---------------------------------------------------------------------------------------------
export interface DbErrorLike {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
}
export function mapDbError(e: DbErrorLike): Failure {
  if (e.code === 'PGRST301' || e.code === 'PGRST302' || e.code === 'PGRST303') return fail(401, 'unauthorized', 'Sign in again.');
  return fail(502, 'upstream_error', 'Something went wrong. Try again later.');
}
