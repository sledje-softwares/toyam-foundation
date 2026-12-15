// Request flow of the `evidence-upload` function against an injected gateway (tested from Node with
// fakes). The Deno entry point (../../evidence-upload/index.ts) wires the gateway to a supabase-js
// client carrying the CALLER's JWT: no service-role key is used (rule 4). The database decides who
// may upload (can_upload_evidence_at, evidence_upload_target); this layer validates, maps errors and
// presigns R2 PUTs bound to each file's SHA-256, size and type.
import { copyRule, type DbErrorLike, type Failure, fail, mapDbError, parseRequest, type UploadRequest } from './logic.ts';
import { isOfficeRequest, type OfficeRequest, parseOfficeRequest } from './office.ts';
import { caseFileKey, derivativeKey, evidenceKey, presignEvidencePut, type R2Config } from '../r2/presign.ts';

export const MAX_BODY_CHARS = 64_000;

export interface Gateway {
  /** auth.getUser with the bearer token; the user id, or null when the session is not valid. */
  verifyCaller(): Promise<string | null>;
  /** rpc with the caller's own client. */
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: DbErrorLike | null }>;
  /** Error log without secrets (codes / ids only). */
  logError(msg: string): void;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

const err = (f: Failure): Reply => ({ status: f.status, body: { ok: false, error: f.error } });

export async function handleEvidenceUpload(
  method: string,
  hasAuth: boolean,
  bodyText: string,
  gw: Gateway,
  r2: R2Config | null,
  now: () => Date = () => new Date(),
): Promise<Reply> {
  if (method !== 'POST') return err(fail(405, 'method_not_allowed', 'Use POST.'));
  if (!hasAuth) return err(fail(401, 'unauthorized', 'Sign in again.'));
  if (bodyText.length > MAX_BODY_CHARS) return err(fail(400, 'invalid_body', 'The request is too large.'));
  // SEC-EF-4: the caller is verified before the body is parsed or the storage configuration is revealed.
  const uid = await gw.verifyCaller();
  if (!uid) return err(fail(401, 'unauthorized', 'Sign in again.'));
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return err(fail(400, 'invalid_body', 'Send a JSON object.'));
  }
  const notConfigured = (): Reply => {
    gw.logError('R2 is not configured');
    return err(fail(503, 'storage_not_configured', 'File storage is not available. Try again later.'));
  };
  if (isOfficeRequest(body)) {
    const office = parseOfficeRequest(body);
    if (!office.ok) return err(office.failure);
    return r2 ? handleOffice(office.value, uid, gw, r2, now()) : notConfigured();
  }
  const parsed = parseRequest(body);
  if (!parsed.ok) return err(parsed.failure);
  const req = parsed.value;
  if (!r2) return notConfigured();

  const call = async (fn: string, args: Record<string, unknown>): Promise<{ data: unknown } | Reply> => {
    const { data, error } = await gw.rpc(fn, args);
    if (error) {
      const f = mapDbError(error);
      if (f.status >= 500) gw.logError(`${fn} failed: ${error.code ?? 'unknown'} user ${uid} task ${req.task_id}`);
      return err(f);
    }
    return { data };
  };
  const isReply = (r: { data: unknown } | Reply): r is Reply => 'status' in r;

  if (req.derivatives.length > 0) return handleDerivatives(req, call, isReply, r2, now());

  // 1. Upload window per capture time (open task, or the D43 late / drain window); distinct times in parallel.
  const refused: string[] = [];
  const times = [...new Set(req.files.map((f) => f.device_captured_at))];
  const windows = await Promise.all(times.map((at) => call('can_upload_evidence_at', { p_task_id: req.task_id, p_device_captured_at: at })));
  for (let i = 0; i < times.length; i++) {
    const r = windows[i];
    if (isReply(r)) return r;
    if (r.data !== true) refused.push(...req.files.filter((f) => f.device_captured_at === times[i]).map((f) => f.sha256));
  }
  if (refused.length > 0) {
    const f = fail(403, 'upload_window_closed', 'These files were taken after access ended and cannot be sent.');
    return { status: f.status, body: { ok: false, error: { ...f.error, refused } } };
  }

  // 2. The task's case and which files it already stores.
  const t = await call('evidence_upload_target', { p_task_id: req.task_id, p_sha256: req.files.map((f) => f.sha256) });
  if (isReply(t)) return t;
  const row = (Array.isArray(t.data) ? t.data[0] : t.data) as { case_id?: unknown; stored_sha256?: unknown } | undefined;
  if (!row || typeof row.case_id !== 'string') {
    gw.logError(`evidence_upload_target returned no case: user ${uid} task ${req.task_id}`);
    return err(fail(502, 'upstream_error', 'Something went wrong. Try again later.'));
  }
  if (row.case_id !== req.case_id) return err(fail(400, 'invalid_input', 'task_id does not belong to case_id.', 'case_id'));
  const stored = new Set(Array.isArray(row.stored_sha256) ? (row.stored_sha256 as string[]) : []);

  // 3. One short-lived PUT per new file, bound to its hash and size.
  const at = now();
  const files = await Promise.all(req.files.map(async (f) => {
    const storage_path = evidenceKey(req.case_id, req.task_id, f.sha256, f.ext);
    if (stored.has(f.sha256)) return { sha256: f.sha256, status: 'already_stored', storage_path };
    const put = await presignEvidencePut(r2, storage_path, f.sha256, at, { contentLength: f.size, contentType: f.mime });
    return { sha256: f.sha256, status: 'upload', storage_path, method: 'PUT', ...put };
  }));
  return { status: 200, body: { ok: true, case_id: req.case_id, files } };
}

type CallFn = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown } | Reply>;

/**
 * Shrunk copies of photos the caller already stored (D51), and the poster frame of a video (512 px only, D74). A
 * rebuildable cache, so a copy whose original is not usable, or a width the original does not take, is answered
 * `skipped` (the app drops it) instead of failing the request.
 * The upload rule is the one that lets the database record the copy (device_derivative_target).
 */
async function handleDerivatives(
  req: UploadRequest,
  call: CallFn,
  isReply: (r: { data: unknown } | Reply) => r is Reply,
  r2: R2Config,
  at: Date,
): Promise<Reply> {
  const originals = [...new Set(req.derivatives.map((d) => d.original_sha256))];
  const t = await call('device_derivative_target', { p_task_id: req.task_id, p_originals: originals });
  if (isReply(t)) return t;
  const row = t.data as { case_id?: unknown; allowed?: unknown; originals?: unknown } | null;
  if (!row || typeof row.case_id !== 'string' || typeof row.originals !== 'object' || row.originals === null) {
    return err(fail(502, 'upstream_error', 'Something went wrong. Try again later.'));
  }
  if (row.case_id !== req.case_id) return err(fail(400, 'invalid_input', 'task_id does not belong to case_id.', 'case_id'));
  if (row.allowed !== true) {
    return err(fail(403, 'upload_window_closed', 'Copies can no longer be sent for this case.'));
  }
  const known = row.originals as Record<string, unknown>;
  const derivatives = [];
  for (const d of req.derivatives) {
    const base = { original_sha256: d.original_sha256, width: d.width, sha256: d.sha256 };
    const rule = copyRule(Object.prototype.hasOwnProperty.call(known, d.original_sha256) ? known[d.original_sha256] : undefined);
    // Not a photo / video of the caller's on this case, or a width that original does not take (a video has only its
    // 512 px frame, D74): the app drops the copy.
    if (!rule || !rule.accepts.includes(d.width)) {
      derivatives.push({ ...base, status: 'skipped' });
      continue;
    }
    const storage_path = derivativeKey(req.case_id, d.original_sha256, d.width, d.sha256);
    if (rule.recorded.includes(d.width)) {
      derivatives.push({ ...base, status: 'already_stored', storage_path });
      continue;
    }
    const put = await presignEvidencePut(r2, storage_path, d.sha256, at, { contentLength: d.size, contentType: 'image/jpeg' });
    derivatives.push({ ...base, status: 'upload', storage_path, method: 'PUT', ...put });
  }
  return { status: 200, body: { ok: true, case_id: req.case_id, files: [], derivatives } };
}

/**
 * Files office staff add to a case from their computer (D92): no task and no capture window; office_upload_target()
 * checks the caller's scope (D44) and the case's status. Files and their copies are signed together.
 */
async function handleOffice(req: OfficeRequest, uid: string, gw: Gateway, r2: R2Config, at: Date): Promise<Reply> {
  const { data, error } = await gw.rpc('office_upload_target', { p_case_id: req.case_id, p_sha256: req.files.map((f) => f.sha256) });
  if (error) {
    // 55000: closed / cancelled case; the database's message is written for people
    if (error.code === '55000' || error.code === '42501') return err(fail(403, 'forbidden', error.message ?? 'You cannot add files to this case.'));
    const f = mapDbError(error);
    if (f.status >= 500) gw.logError(`office_upload_target failed: ${error.code ?? 'unknown'} user ${uid} case ${req.case_id}`);
    return err(f);
  }
  const row = data as { case_id?: unknown; stored_sha256?: unknown } | null;
  if (!row || row.case_id !== req.case_id || !Array.isArray(row.stored_sha256)) {
    gw.logError(`office_upload_target gave no answer: user ${uid} case ${req.case_id}`);
    return err(fail(502, 'upstream_error', 'Something went wrong. Try again later.'));
  }
  const stored = new Set(row.stored_sha256 as string[]);
  const files = await Promise.all(req.files.map(async (f) => {
    const storage_path = caseFileKey(req.case_id, f.sha256, f.ext);
    if (stored.has(f.sha256)) return { sha256: f.sha256, status: 'already_stored', storage_path };
    const put = await presignEvidencePut(r2, storage_path, f.sha256, at, { contentLength: f.size, contentType: f.mime });
    const copies = await Promise.all(f.copies.map(async (c) => {
      const path = derivativeKey(req.case_id, f.sha256, c.width, c.sha256);
      return { width: c.width, sha256: c.sha256, storage_path: path, method: 'PUT',
        ...(await presignEvidencePut(r2, path, c.sha256, at, { contentLength: c.size, contentType: 'image/jpeg' })) };
    }));
    return { sha256: f.sha256, status: 'upload', storage_path, method: 'PUT', ...put, copies };
  }));
  return { status: 200, body: { ok: true, case_id: req.case_id, files } };
}
