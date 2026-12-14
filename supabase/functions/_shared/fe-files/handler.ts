// Request flow of the `fe-files` function (D85) against an injected gateway (tested from Node with fakes). The Deno
// entry point (../../fe-files/index.ts) wires the gateway to a supabase-js client carrying the CALLER's JWT: the
// database decides who may upload (fe_upload_allowed) and who may open a file (fe_file_for_view, security invoker,
// so RLS decides); no service-role key is used for the access decision (rule 4). This layer validates the key layout,
// type and size, maps errors, and presigns: a PUT bound to size / SHA-256 / type with the R2 write token, or a 300 s
// GET with the R2 read token. A row the caller cannot read is `not_found`, exactly like a row that does not exist.
import {
  type DbErrorLike, EXT_MIME, type Failure, fail, FE_FILES_LIMITS, fallbackFileName, mapDbError, MAX_BODY_CHARS, ownPrefixOnly,
  parseFeKey, parseRequest, type UploadRequest, VIEW_KIND_AREA, type ViewRequest,
} from './logic.ts';
import { contentDisposition, createRateLimit, type RateLimit, safeFileName, VIEW_EXPIRES_SECONDS } from '../evidence-view/logic.ts';
import { presignEvidenceGet, presignEvidencePut, type R2Config } from '../r2/presign.ts';

export { FE_FILES_LIMITS, MAX_BODY_CHARS };

export interface Gateway {
  /** auth.getUser with the bearer token; the user id, or null when the session is not valid. */
  verifyCaller(): Promise<string | null>;
  /** rpc with the caller's own client. */
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: DbErrorLike | null }>;
  /** Error log without secrets (codes / ids only). */
  logError(msg: string): void;
}

/** R2 credentials: `write` signs PUTs (R2_ACCESS_KEY_ID pair), `read` signs GETs (R2_READ_* pair, else the write pair). */
export interface FeR2 {
  write: R2Config | null;
  read: R2Config | null;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
  retryAfter?: number;
}

const err = (f: Failure): Reply => ({
  status: f.status, body: { ok: false, error: f.error }, ...(f.retryAfter ? { retryAfter: f.retryAfter } : {}),
});

export function createFeFilesRateLimit(): RateLimit {
  return createRateLimit(FE_FILES_LIMITS);
}

export async function handleFeFiles(
  method: string,
  hasAuth: boolean,
  bodyText: string,
  gw: Gateway,
  r2: FeR2,
  limit: RateLimit,
  now: () => Date = () => new Date(),
): Promise<Reply> {
  if (method !== 'POST') return err(fail(405, 'method_not_allowed', 'Use POST.'));
  if (!hasAuth) return err(fail(401, 'unauthorized', 'Sign in again.'));
  if (bodyText.length > MAX_BODY_CHARS) return err(fail(400, 'invalid_body', 'The request is too large.'));
  // SEC-EF-4: the caller is verified before the body is parsed or the storage configuration is revealed.
  const uid = await gw.verifyCaller();
  if (!uid) return err(fail(401, 'unauthorized', 'Sign in again.'));
  const wait = limit.take(uid, 1, now().getTime());
  if (wait !== null) return err({ ...fail(429, 'rate_limited', 'Too many file requests. Wait a moment and try again.'), retryAfter: wait });
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return err(fail(400, 'invalid_body', 'Send a JSON object.'));
  }
  const parsed = parseRequest(body);
  if (!parsed.ok) return err(parsed.failure);
  const req = parsed.value;
  return req.action === 'upload' ? upload(req, uid, gw, r2.write, now) : view(req, uid, gw, r2.read, now);
}

async function upload(req: UploadRequest, uid: string, gw: Gateway, r2: R2Config | null, now: () => Date): Promise<Reply> {
  // Card photos and signed page photos are only ever written by the operator for themself.
  if (ownPrefixOnly(req.key) && req.key.userId !== uid.toLowerCase()) {
    return err(fail(403, 'forbidden', 'You cannot upload this file.'));
  }
  if (!r2) {
    gw.logError('R2 write token is not configured');
    return err(fail(503, 'storage_not_configured', 'File storage is not available. Try again later.'));
  }
  const { data, error } = await gw.rpc('fe_upload_allowed', { p_r2_key: req.r2_key, p_mime: req.mime, p_size_bytes: req.size_bytes });
  if (error) {
    const f = mapDbError(error);
    if (f.status >= 500) gw.logError(`fe_upload_allowed failed: ${error.code ?? 'unknown'} user ${uid}`);
    return err(f);
  }
  if (data !== true) return err(fail(403, 'forbidden', 'You cannot upload this file.'));
  const put = await presignEvidencePut(r2, req.r2_key, req.sha256, now(), { contentLength: req.size_bytes, contentType: req.mime });
  return { status: 200, body: { ok: true, action: 'upload', r2_key: req.r2_key, method: 'PUT', ...put } };
}

interface ViewRow {
  r2_key?: unknown;
  mime?: unknown;
  file_name?: unknown;
}

async function view(req: ViewRequest, uid: string, gw: Gateway, r2: R2Config | null, now: () => Date): Promise<Reply> {
  const { data, error } = await gw.rpc('fe_file_for_view', { p_kind: req.kind, p_id: req.id });
  if (error) {
    const f = mapDbError(error);
    if (f.status >= 500) gw.logError(`fe_file_for_view failed: ${error.code ?? 'unknown'} user ${uid}`);
    return err(f);
  }
  const row = (Array.isArray(data) ? data[0] : data) as ViewRow | null | undefined;
  if (!row || typeof row !== 'object') return err(fail(404, 'not_found', 'No such file, or you cannot open it.'));
  if (row.r2_key === null || row.r2_key === undefined) {
    // e.g. a signed copy whose PDF is still being compiled from its page photos
    return err(fail(409, 'no_file', 'This file is not ready yet. Try again in a minute.'));
  }
  // The key comes only from the database row and is signed only when it follows the layout for this kind.
  const key = parseFeKey(row.r2_key);
  if (!key || key.area !== VIEW_KIND_AREA[req.kind]) {
    gw.logError(`fe file key mismatch: ${req.kind} ${req.id} user ${uid}`);
    return err(fail(502, 'unavailable', 'This file cannot be opened. Ask an admin.'));
  }
  if (!r2) {
    gw.logError('R2 read token is not configured');
    return err(fail(503, 'storage_not_configured', 'File storage is not available. Try again later.'));
  }
  // Served as the type its extension allows (the upload was bound to that type), never what a row or uploader says.
  const contentType = EXT_MIME[key.ext];
  const fileName = safeFileName(typeof row.file_name === 'string' ? row.file_name : null, fallbackFileName(key));
  const disposition = req.download ? 'attachment' : 'inline';
  const at = now();
  const g = await presignEvidenceGet(r2, row.r2_key as string, at, {
    contentType, contentDisposition: contentDisposition(disposition, fileName), expiresSeconds: VIEW_EXPIRES_SECONDS,
  });
  return {
    status: 200,
    body: {
      ok: true, action: 'view', kind: req.kind, id: req.id, url: g.url,
      expires_at: new Date(at.getTime() + VIEW_EXPIRES_SECONDS * 1000).toISOString(), expires_in: VIEW_EXPIRES_SECONDS,
      content_type: contentType, file_name: fileName, disposition,
    },
  };
}
