// Security negative cases for the edge functions (security round 2026-11-28, agent C). Drives the shared
// handlers with fakes, like admin-users.test.ts / evidence-upload.test.ts. Findings: docs/15-security-findings/
// C-edge-functions.md. A test that exposes a real problem is marked `todo: 'SEC-EF-n …'` so the suite stays green.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Gateway as AdminGateway, handleAdminUsers, MAX_BODY_CHARS as ADMIN_MAX } from '../../../supabase/functions/_shared/admin-users/handler.ts';
import { mapAuthError, parseFieldSignIn } from '../../../supabase/functions/_shared/admin-users/logic.ts';
import { type Gateway as UploadGateway, handleEvidenceUpload } from '../../../supabase/functions/_shared/evidence-upload/handler.ts';
import { MAX_BYTES, mapDbError as uploadDbError, userBearer } from '../../../supabase/functions/_shared/evidence-upload/logic.ts';
import { type Gateway as ViewGateway, handleEvidenceView } from '../../../supabase/functions/_shared/evidence-view/handler.ts';
import { canInline, contentDisposition, createRateLimit, serveType } from '../../../supabase/functions/_shared/evidence-view/logic.ts';
import { type Gateway as DrainGateway, handleFieldDrain } from '../../../supabase/functions/_shared/field-drain/handler.ts';
import { type Gateway as SendGateway, handleReportSend, type Mailer } from '../../../supabase/functions/_shared/report-send/handler.ts';
import { bearerToken, buildEnvelope, type ClaimedSend, readSendConfig, secretMatches } from '../../../supabase/functions/_shared/report-send/logic.ts';
import { buildMime } from '../../../supabase/functions/_shared/send/mime.ts';

const TAG = 'SECTEST-2026-11-28';
const CASE = '3e500000-0000-4000-8000-000000000001';
const OTHER_CASE = '3e500000-0000-4000-8000-000000000099';
const TASK = '3e600000-0000-4000-8000-000000000001';
const UID = '3e700000-0000-4000-8000-000000000001';
const SHA = 'a1'.repeat(32);
const R2 = { accountId: 'acct', bucket: 'evidence', accessKeyId: 'AKID', secretAccessKey: 'TOPSECRETVALUE-' + TAG };
const NOW = () => new Date('2026-11-28T12:00:00Z');

// ---------------------------------------------------------------------------------------------
// admin-users
// ---------------------------------------------------------------------------------------------
function adminGw(opts: { uid?: string | null; admin?: boolean } = {}) {
  const service: string[] = [];
  const caller: string[] = [];
  const gw: AdminGateway = {
    async verifyCaller() { caller.push('verify'); return opts.uid === undefined ? UID : opts.uid; },
    async callerIsActiveAdmin() { caller.push('is_admin'); return opts.admin ?? true; },
    async getProfile(id) { caller.push('getProfile'); return { id, full_name: 'X', role: 'office', is_active: true }; },
    async findPhoneOwner() { return null; },
    async setProfileActive() { caller.push('setProfileActive'); return { rows: 1, error: null }; },
    async createAuthUser() { service.push('createAuthUser'); return { id: '3e700000-0000-4000-8000-0000000000aa', error: null }; },
    async updateAuthUser() { service.push('updateAuthUser'); return { error: null }; },
    async getAuthUser() { service.push('getAuthUser'); return { email: null, phone: null }; },
    async writeAudit(row) { service.push(`audit:${JSON.stringify(row)}`); return { error: null }; },
    logError() {},
  };
  return { gw, service, caller };
}
const adminBody = (b: Record<string, unknown>) => JSON.stringify(b);

describe('SEC admin-users: authentication and role', () => {
  it('no Authorization header: 401 before any gateway call', async () => {
    const { gw, service, caller } = adminGw();
    const r = await handleAdminUsers('POST', false, adminBody({ action: 'reset_password', user_id: UID }), gw, 'mobile_password');
    assert.equal(r.status, 401);
    assert.deepEqual([...service, ...caller], []);
  });
  it('expired / forged / malformed JWT (auth.getUser fails): 401, service client never used', async () => {
    const { gw, service } = adminGw({ uid: null });
    const r = await handleAdminUsers('POST', true, adminBody({ action: 'create', full_name: 'Eve', role: 'admin', email: 'eve@x.co' }), gw, 'mobile_password');
    assert.equal(r.status, 401);
    assert.deepEqual(service, []);
  });
  for (const role of ['field', 'office', 'orchestrator']) {
    it(`${role} caller (is_admin false): 403 and no auth admin API call, even for create admin`, async () => {
      const { gw, service } = adminGw({ admin: false });
      const r = await handleAdminUsers('POST', true, adminBody({ action: 'create', full_name: 'Eve', role: 'admin', email: 'eve@x.co' }), gw, 'mobile_password');
      assert.equal(r.status, 403);
      assert.deepEqual(service, []);
    });
  }
  it('authorisation runs before body parsing: a non-admin cannot probe validation', async () => {
    const { gw } = adminGw({ admin: false });
    const r = await handleAdminUsers('POST', true, '{not json', gw, 'mobile_password');
    assert.equal(r.status, 403);
  });
  it('oversized and malformed bodies are refused (admin caller)', async () => {
    const { gw, service } = adminGw();
    assert.equal((await handleAdminUsers('POST', true, 'x'.repeat(ADMIN_MAX + 1), gw, 'mobile_password')).status, 400);
    assert.equal((await handleAdminUsers('POST', true, '[1,2]', gw, 'mobile_password')).status, 400);
    assert.equal((await handleAdminUsers('POST', true, '{"action":"reset_password","user_id":"../x"}', gw, 'mobile_password')).status, 400);
    assert.equal((await handleAdminUsers('POST', true, '{"action":"__proto__"}', gw, 'mobile_password')).status, 400);
    assert.deepEqual(service, []);
  });
  it('self-deactivation is refused whatever the user_id case', async () => {
    const { gw } = adminGw();
    const r = await handleAdminUsers('POST', true, adminBody({ action: 'set_active', user_id: UID.toUpperCase(), active: false }), gw, 'mobile_password');
    assert.equal(r.status, 403);
    assert.equal((r.body.error as { code: string }).code, 'self_deactivate');
  });
  it('temporary password is returned once and never written to the audit row', async () => {
    const { gw, service } = adminGw();
    const r = await handleAdminUsers('POST', true, adminBody({ action: 'reset_password', user_id: '3e700000-0000-4000-8000-0000000000bb' }), gw, 'mobile_password');
    assert.equal(r.status, 200);
    const pw = r.body.temporary_password as string;
    assert.match(pw, /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
    assert.ok(service.every((s) => !s.includes(pw)));
  });
  it('unknown auth errors map to a generic message (no upstream text leaks)', () => {
    const f = mapAuthError({ code: 'unexpected_failure', status: 500, message: 'pq: relation auth.users at 10.0.0.3 failed' });
    assert.equal(f.status, 502);
    assert.doesNotMatch(f.error.message, /10\.0\.0\.3|relation/);
  });
  it('FIELD_SIGN_IN typo silently falls back to mobile_password (SEC-EF-9 config cliff, documented)', () => {
    assert.equal(parseFieldSignIn('email-password'), 'mobile_password');
    assert.equal(parseFieldSignIn('EMAIL_PASSWORD'), 'mobile_password');
    assert.equal(parseFieldSignIn(undefined), 'mobile_password');
  });
});

// ---------------------------------------------------------------------------------------------
// evidence-upload
// ---------------------------------------------------------------------------------------------
type RpcRes = { data: unknown; error: { code?: string; message?: string; hint?: string } | null };
function uploadGw(results: Record<string, RpcRes>, uid: string | null = UID) {
  const calls: string[] = [];
  const gw: UploadGateway = {
    async verifyCaller() { calls.push('verify'); return uid; },
    async rpc(fn) { calls.push(fn); return results[fn] ?? { data: null, error: { code: 'XX000', message: 'internal detail at db-host:5432' } }; },
    logError() {},
  };
  return { gw, calls };
}
const okRpc: Record<string, RpcRes> = {
  can_upload_evidence_at: { data: true, error: null },
  evidence_upload_target: { data: [{ case_id: CASE, stored_sha256: [] }], error: null },
};
const file = (o: Record<string, unknown> = {}) => ({ sha256: SHA, size: 800_000, mime: 'image/jpeg', device_captured_at: '2026-11-28T10:00:00Z', ...o });
const upBody = (o: Record<string, unknown> = {}) => JSON.stringify({ task_id: TASK, case_id: CASE, files: [file()], ...o });

describe('SEC evidence-upload: presign tampering', () => {
  it('no Authorization header: 401; GET: 405', async () => {
    const { gw, calls } = uploadGw(okRpc);
    assert.equal((await handleEvidenceUpload('POST', false, upBody(), gw, R2, NOW)).status, 401);
    assert.equal((await handleEvidenceUpload('GET', true, '', gw, R2, NOW)).status, 405);
    assert.deepEqual(calls, []);
  });
  it('invalid session (forged / expired / anon key): 401 and no rpc, no URL', async () => {
    const { gw, calls } = uploadGw(okRpc, null);
    const r = await handleEvidenceUpload('POST', true, upBody(), gw, R2, NOW);
    assert.equal(r.status, 401);
    assert.deepEqual(calls, ['verify']);
  });
  it('the caller is verified before the body is parsed or the config revealed (SEC-EF-4, fixed)', async () => {
    const { gw, calls } = uploadGw(okRpc, null);
    const r = await handleEvidenceUpload('POST', true, '{"task_id":"x"}', gw, null, NOW);
    assert.equal(r.status, 401, 'an unauthenticated caller should get 401, not a validation or 503 storage_not_configured reply');
    assert.deepEqual(calls, ['verify']);
  });
  it('the anon / publishable key and non-user tokens are not treated as a session (SEC-EF-4, fixed)', () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const jwt = (p: Record<string, unknown>) => `${b64({ alg: 'ES256', typ: 'JWT' })}.${b64(p)}.sig`;
    const ANON = jwt({ role: 'anon', iss: 'supabase' });
    const USER = jwt({ role: 'authenticated', sub: UID });
    assert.equal(userBearer(`Bearer ${USER}`, [ANON]), USER);
    for (const h of [null, '', 'Bearer', `Basic ${USER}`, `Bearer ${USER} x`, `Bearer ${ANON}`, 'Bearer sb_publishable_abc', 'Bearer sb_secret_abc',
      `Bearer ${jwt({ role: 'service_role' })}`, `Bearer ${jwt({ role: 'authenticated' })}`, 'Bearer a.b.c', 'Bearer abc']) {
      assert.equal(userBearer(h, [ANON]), null, String(h));
    }
    // a key listed as public is refused even if its payload looked like a user's
    assert.equal(userBearer(`Bearer ${USER}`, [USER]), null);
  });
  it('size above the per-type cap: 413 before any rpc', async () => {
    for (const [mime, cap] of [['image/jpeg', MAX_BYTES.image], ['application/pdf', MAX_BYTES.application], ['audio/mpeg', MAX_BYTES.audio], ['video/mp4', MAX_BYTES.video]] as const) {
      const { gw, calls } = uploadGw(okRpc);
      const r = await handleEvidenceUpload('POST', true, upBody({ files: [file({ mime, size: cap + 1 })] }), gw, R2, NOW);
      assert.equal(r.status, 413, mime);
      assert.deepEqual(calls, ['verify'], 'only the caller check (SEC-EF-4), no rpc');
    }
    const { gw } = uploadGw(okRpc);
    for (const size of [-1, 0, 1.5, '100', 1e308, Number.MAX_SAFE_INTEGER + 2]) {
      const r = await handleEvidenceUpload('POST', true, upBody({ files: [file({ size })] }), gw, R2, NOW);
      assert.ok(r.status === 400 || r.status === 413, String(size));
    }
  });
  it('content-type spoofing: script-capable and unknown types are refused', async () => {
    const { gw } = uploadGw(okRpc);
    for (const mime of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/javascript', 'image/jpeg/../html', 'image/jpeg\r\nx: y', 'IMAGE/SVG+XML']) {
      const r = await handleEvidenceUpload('POST', true, upBody({ files: [file({ mime })] }), gw, R2, NOW);
      assert.equal(r.status, 400, mime);
    }
    // parameters are dropped and the extension comes from the allow-list, never from the client
    const r = await handleEvidenceUpload('POST', true, upBody({ files: [file({ mime: 'image/jpeg; name=x.html' })] }), gw, R2, NOW);
    assert.equal(r.status, 200);
    const f = (r.body.files as { storage_path: string }[])[0];
    assert.equal(f.storage_path, `cases/${CASE}/tasks/${TASK}/${SHA}.jpg`);
  });
  it('path traversal: ids and hashes are strictly validated, so the key cannot leave its prefix', async () => {
    const { gw } = uploadGw(okRpc);
    for (const o of [{ task_id: `../${TASK}` }, { case_id: `${CASE}/../x` }, { files: [file({ sha256: `../${'a'.repeat(61)}` })] }, { files: [file({ sha256: SHA.toUpperCase() })] }]) {
      assert.equal((await handleEvidenceUpload('POST', true, upBody(o), gw, R2, NOW)).status, 400, JSON.stringify(o));
    }
  });
  it('other case_id: task belongs to another case → 400, no URL', async () => {
    const { gw } = uploadGw({ ...okRpc, evidence_upload_target: { data: [{ case_id: OTHER_CASE, stored_sha256: [] }], error: null } });
    const r = await handleEvidenceUpload('POST', true, upBody(), gw, R2, NOW);
    assert.equal(r.status, 400);
    assert.ok(!JSON.stringify(r.body).includes('X-Amz-Signature'));
  });
  it('operator without a task (window refused / 42501): 403, no URL, no target lookup', async () => {
    const refused = uploadGw({ ...okRpc, can_upload_evidence_at: { data: false, error: null } });
    const r = await handleEvidenceUpload('POST', true, upBody(), refused.gw, R2, NOW);
    assert.equal(r.status, 403);
    assert.ok(!refused.calls.includes('evidence_upload_target'));
    const denied = uploadGw({ ...okRpc, evidence_upload_target: { data: null, error: { code: '42501', message: 'Task not found' } } });
    assert.equal((await handleEvidenceUpload('POST', true, upBody(), denied.gw, R2, NOW)).status, 403);
  });
  it('the PUT signs host, content-length and x-amz-content-sha256; the R2 secret never appears', async () => {
    const { gw } = uploadGw(okRpc);
    const r = await handleEvidenceUpload('POST', true, upBody(), gw, R2, NOW);
    const f = (r.body.files as { url: string }[])[0];
    const u = new URL(f.url);
    assert.equal(u.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host;x-amz-content-sha256');
    assert.equal(u.searchParams.get('X-Amz-Expires'), '600');
    assert.ok(!JSON.stringify(r.body).includes(R2.secretAccessKey));
  });
  it('the PUT also fixes the stored Content-Type (SEC-EF-3, fixed)', async () => {
    const { gw } = uploadGw(okRpc);
    const r = await handleEvidenceUpload('POST', true, upBody({ files: [file({ mime: 'IMAGE/JPEG; x=y' })] }), gw, R2, NOW);
    const f = (r.body.files as { url: string; headers: Record<string, string> }[])[0];
    const u = new URL(f.url);
    assert.match(u.searchParams.get('X-Amz-SignedHeaders') ?? '', /content-type/);
    assert.equal(f.headers['content-type'], 'image/jpeg', 'the client is told the exact signed type to send');
  });
  it('replay: the same request twice yields URLs for the same content-addressed key only (no new object names)', async () => {
    const { gw } = uploadGw(okRpc);
    const a = await handleEvidenceUpload('POST', true, upBody(), gw, R2, NOW);
    const b = await handleEvidenceUpload('POST', true, upBody(), gw, R2, NOW);
    assert.equal((a.body.files as { storage_path: string }[])[0].storage_path, (b.body.files as { storage_path: string }[])[0].storage_path);
  });
  it('unexpected database errors are generic (no internals)', async () => {
    const { gw } = uploadGw({});
    const r = await handleEvidenceUpload('POST', true, upBody(), gw, R2, NOW);
    assert.equal(r.status, 502);
    assert.doesNotMatch(JSON.stringify(r.body), /db-host|5432/);
  });
  it('22xxx database errors echo the Postgres message (SEC-EF-10, informational)', () => {
    const f = uploadDbError({ code: '22P02', message: 'invalid input syntax for type uuid: "x"' });
    assert.equal(f.error.message, 'invalid input syntax for type uuid: "x"');
  });
  it('oversized and malformed JSON bodies', async () => {
    const { gw, calls } = uploadGw(okRpc);
    assert.equal((await handleEvidenceUpload('POST', true, 'x'.repeat(64_001), gw, R2, NOW)).status, 400);
    assert.equal((await handleEvidenceUpload('POST', true, '{"task_id":', gw, R2, NOW)).status, 400);
    assert.equal((await handleEvidenceUpload('POST', true, 'null', gw, R2, NOW)).status, 400);
    assert.equal((await handleEvidenceUpload('POST', true, JSON.stringify({ task_id: TASK, case_id: CASE, files: Array(31).fill(file()) }), gw, R2, NOW)).status, 400);
    assert.ok(calls.every((c) => c === 'verify'), 'only the caller check runs (SEC-EF-4), no rpc');
    assert.equal(calls.length, 3, 'the oversized body is refused before the caller check');
  });
});

// ---------------------------------------------------------------------------------------------
// evidence-view
// ---------------------------------------------------------------------------------------------
const EV = '3e800000-0000-4000-8000-000000000001';
const AT = '3e900000-0000-4000-8000-000000000001';
type EvRow = Record<string, unknown>;
function viewGw(ev: EvRow[] = [], at: Record<string, unknown>[] = [], uid: string | null = UID) {
  const signed: { path: string; download: string | null }[] = [];
  const gw: ViewGateway = {
    async verifyCaller() { return uid; },
    async selectEvidence(ids) { return { data: ev.filter((r) => ids.includes(r.id as string)) as never, error: null }; },
    async selectAttachments(ids) { return { data: at.filter((r) => ids.includes(r.id as string)) as never, error: null }; },
    async selectDerivatives() { return { data: [], error: null }; },
    async signStorage(_b, path, _s, download) { signed.push({ path, download }); return `https://sb.example/sign/${path}?token=t`; },
    logError() {},
  };
  return { gw, signed };
}
const evRow = (o: Record<string, unknown> = {}) => ({
  id: EV, case_id: CASE, evidence_type: 'photo', storage_backend: 'r2', storage_path: `cases/${CASE}/tasks/${TASK}/${SHA}.jpg`,
  mime_type: 'image/jpeg', original_filename: 'IMG_1.jpg', cloud_purged_at: null, sha256: SHA, size_bytes: 10, ...o,
});
const open = () => createRateLimit({ calls: 1000, ids: 100_000 });
const view = (gw: ViewGateway, b: Record<string, unknown>) => handleEvidenceView('POST', true, JSON.stringify(b), gw, R2, open(), NOW);

describe('SEC evidence-view: IDOR, inline types, rate limit', () => {
  it('no header: 401; invalid session: 401', async () => {
    const { gw } = viewGw([evRow()]);
    assert.equal((await handleEvidenceView('POST', false, JSON.stringify({ evidence_ids: [EV] }), gw, R2, open(), NOW)).status, 401);
    assert.equal((await handleEvidenceView('POST', true, JSON.stringify({ evidence_ids: [EV] }), viewGw([evRow()], [], null).gw, R2, open(), NOW)).status, 401);
  });
  it('IDOR: a row RLS hides answers exactly like a missing one (not_found, no URL)', async () => {
    const { gw } = viewGw([]);
    const r = await view(gw, { evidence_ids: [EV], attachment_ids: [AT] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.files, [{ kind: 'evidence', id: EV, error: 'not_found' }, { kind: 'attachment', id: AT, error: 'not_found' }]);
  });
  it('script-capable types recorded in the database are never served inline (R2 and Storage)', async () => {
    for (const mime of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/xml', 'text/javascript', 'text/html; charset=utf-8', 'TEXT/HTML', 'image/svg+xml;charset=x', 'multipart/x-mixed-replace']) {
      const { gw, signed } = viewGw([evRow({ mime_type: mime })], [{ id: AT, filename: 'a.html', mime_type: mime, storage_path: `emails/att/${SHA}.html`, sha256: SHA, size_bytes: 1 }]);
      const r = await view(gw, { evidence_ids: [EV], attachment_ids: [AT], disposition: 'inline' });
      const [e, a] = r.body.files as { disposition: string; url: string }[];
      assert.equal(e.disposition, 'attachment', mime);
      assert.match(decodeURIComponent(new URL(e.url).searchParams.get('response-content-disposition') ?? ''), /^attachment;/);
      assert.equal(a.disposition, 'attachment', mime);
      assert.ok(signed[0].download, `storage link for ${mime} must force a download`);
    }
  });
  it('a malformed recorded type becomes application/octet-stream', () => {
    assert.equal(serveType('text/html\r\nX-Evil: 1'), 'application/octet-stream');
    assert.equal(serveType('image/jpeg"; x'), 'application/octet-stream');
    assert.equal(serveType(null), 'application/octet-stream');
  });
  it('text/plain is served inline (SEC-EF-8, informational: R2 sends no nosniff)', () => {
    assert.equal(canInline('text/plain'), true);
  });
  it('the served type is the database type, signed into the R2 URL', async () => {
    const { gw } = viewGw([evRow({ mime_type: 'image/png' })]);
    const r = await view(gw, { evidence_ids: [EV], disposition: 'inline' });
    const u = new URL((r.body.files as { url: string }[])[0].url);
    assert.equal(u.searchParams.get('response-content-type'), 'image/png');
    assert.ok(!JSON.stringify(r.body).includes(R2.secretAccessKey));
  });
  it('stored keys outside the scheme or with traversal are not signed', async () => {
    for (const storage_path of [`cases/${CASE}/tasks/${TASK}/../../${SHA}.jpg`, `derived/${CASE}/${SHA}/w384-${SHA}.jpg`, `/${SHA}.jpg`, 'cases/x/tasks/y/z.jpg']) {
      const { gw } = viewGw([evRow({ storage_path })]);
      const r = await view(gw, { evidence_ids: [EV] });
      assert.deepEqual(r.body.files, [{ kind: 'evidence', id: EV, error: 'unavailable' }], storage_path);
    }
    for (const storage_path of ['emails/../secrets/x', '/emails/x', '']) {
      const { gw, signed } = viewGw([], [{ id: AT, filename: 'a.pdf', mime_type: 'application/pdf', storage_path, sha256: SHA, size_bytes: 1 }]);
      const r = await view(gw, { attachment_ids: [AT] });
      assert.deepEqual(r.body.files, [{ kind: 'attachment', id: AT, error: 'unavailable' }], storage_path);
      assert.equal(signed.length, 0);
    }
  });
  it('an R2 key is signed only when it names the row\'s own case and hash (SEC-API-2, fixed)', async () => {
    const OTHER_TASK = '3e600000-0000-4000-8000-000000000099';
    const OTHER_SHA = 'b2'.repeat(32);
    for (const storage_path of [
      `cases/${OTHER_CASE}/tasks/${TASK}/${SHA}.jpg`, // another case's object
      `cases/${OTHER_CASE}/files/${SHA}.jpg`,
      `cases/${CASE}/tasks/${TASK}/${OTHER_SHA}.jpg`, // another file of the same case
    ]) {
      const { gw } = viewGw([evRow({ storage_path })]);
      const r = await view(gw, { evidence_ids: [EV] });
      assert.deepEqual(r.body.files, [{ kind: 'evidence', id: EV, error: 'unavailable' }], storage_path);
    }
    const noSha = viewGw([evRow({ sha256: null })]);
    assert.deepEqual((await view(noSha.gw, { evidence_ids: [EV] })).body.files, [{ kind: 'evidence', id: EV, error: 'unavailable' }]);
    // the row's own key, under any task folder of its case, still opens
    for (const storage_path of [`cases/${CASE}/tasks/${TASK}/${SHA}.jpg`, `cases/${CASE}/tasks/${OTHER_TASK}/${SHA}.pdf`, `cases/${CASE}/files/${SHA}.jpg`]) {
      const { gw } = viewGw([evRow({ storage_path })]);
      const f = (await view(gw, { evidence_ids: [EV] })).body.files as { url?: string }[];
      assert.ok(f[0].url, storage_path);
    }
  });
  it('file names cannot inject header content', () => {
    const cd = contentDisposition('attachment', 'a"\r\nSet-Cookie: x=1;.pdf');
    assert.doesNotMatch(cd, /[\r\n]/);
    assert.match(cd, /^attachment; filename="a___Set-Cookie: x=1;.pdf"|^attachment; filename="[^"]*"; filename\*=UTF-8''/);
  });
  it('more than 50 ids, malformed ids, oversized and malformed bodies: 400', async () => {
    const { gw } = viewGw();
    const many = Array.from({ length: 51 }, (_, i) => `3e800000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    assert.equal((await view(gw, { evidence_ids: many })).status, 400);
    assert.equal((await view(gw, { evidence_ids: ["' or 1=1 --"] })).status, 400);
    assert.equal((await view(gw, { evidence_ids: [EV], variant: '../original' })).status, 400);
    assert.equal((await handleEvidenceView('POST', true, 'x'.repeat(8_001), gw, R2, open(), NOW)).status, 400);
    assert.equal((await handleEvidenceView('POST', true, '{', gw, R2, open(), NOW)).status, 400);
  });
  it('rate limit: the 61st call in a minute is refused with Retry-After', async () => {
    const l = createRateLimit({ calls: 60, ids: 1000 });
    const { gw } = viewGw([evRow()]);
    for (let i = 0; i < 60; i++) assert.equal((await handleEvidenceView('POST', true, JSON.stringify({ evidence_ids: [EV] }), gw, R2, l, NOW)).status, 200);
    const r = await handleEvidenceView('POST', true, JSON.stringify({ evidence_ids: [EV] }), gw, R2, l, NOW);
    assert.equal(r.status, 429);
    assert.ok((r.retryAfter ?? 0) >= 1);
  });
  it('rate limit is global per user (SEC-EF-6)', { todo: 'SEC-EF-6 the limit lives in one isolate; another isolate starts from zero' }, () => {
    const isolateA = createRateLimit({ calls: 1, ids: 10 });
    const isolateB = createRateLimit({ calls: 1, ids: 10 });
    assert.equal(isolateA.take(UID, 1, 0), null);
    assert.notEqual(isolateB.take(UID, 1, 0), null, 'a second isolate should see the first call');
  });
});

// ---------------------------------------------------------------------------------------------
// field-drain
// ---------------------------------------------------------------------------------------------
const DEV = '5ec7e570-2026-4128-8000-000000000001';
const DSECRET = 'cd'.repeat(32);
function drainGw(check: RpcRes, results: Record<string, RpcRes> = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const gw: DrainGateway = {
    async rpc(fn) { calls.push(fn); return fn === 'drain_check' ? check : results[fn] ?? { data: null, error: { code: 'XX000', message: 'x' } }; },
    logError(m) { logs.push(m); },
  };
  return { gw, calls, logs };
}
const okCheck: RpcRes = { data: [{ result: 'ok', retry_after_seconds: null }], error: null };
const drain = (gw: DrainGateway, b: Record<string, unknown>) => handleFieldDrain('POST', JSON.stringify(b), gw, R2, NOW);

describe('SEC field-drain: device secret and presign', () => {
  it('secret must be 64 hex characters (no short guesses reach the database)', async () => {
    const { gw, calls } = drainGw(okCheck);
    for (const secret of ['', 'a', 'AB'.repeat(32), 'cd'.repeat(31), { $ne: '' }, null]) {
      assert.equal((await drain(gw, { action: 'status', device_id: DEV, secret })).status, 400);
    }
    assert.deepEqual(calls, []);
  });
  it('wrong secret / another user\'s device: 401 device_unknown and nothing else runs', async () => {
    const { gw, calls } = drainGw({ data: [{ result: 'device_unknown' }], error: null });
    const r = await drain(gw, { action: 'presign', device_id: DEV, secret: DSECRET, task_id: TASK, sha256: SHA, ext: 'jpg', mime: 'image/jpeg', size: 1000, device_captured_at: '2026-11-20T10:00:00Z' });
    assert.equal(r.status, 401);
    assert.deepEqual(calls, ['drain_check']);
  });
  it('brute force: a locked device gets 429 with Retry-After (clamped to a day)', async () => {
    const { gw } = drainGw({ data: [{ result: 'device_locked', retry_after_seconds: 10 ** 9 }], error: null });
    const r = await drain(gw, { action: 'status', device_id: DEV, secret: DSECRET });
    assert.equal(r.status, 429);
    assert.equal(r.retryAfter, 86_400);
  });
  it('an unexpected drain_check answer fails closed', async () => {
    for (const data of [null, [], [{ result: 'OK' }], [{}], 'ok']) {
      const { gw, calls } = drainGw({ data, error: null });
      assert.equal((await drain(gw, { action: 'status', device_id: DEV, secret: DSECRET })).status, 500);
      assert.deepEqual(calls, ['drain_check']);
    }
  });
  it('reuse after the 7-day window: 410 drain_window_closed', async () => {
    const { gw } = drainGw(okCheck, { drain_authorize_upload: { data: null, error: { code: '42501', hint: 'drain_window_closed', message: 'closed' } } });
    const r = await drain(gw, { action: 'presign', device_id: DEV, secret: DSECRET, task_id: TASK, sha256: SHA, ext: 'jpg', mime: 'image/jpeg', size: 1000, device_captured_at: '2026-11-20T10:00:00Z' });
    assert.equal(r.status, 410);
  });
  it('the secret is never logged', async () => {
    const { gw, logs } = drainGw({ data: null, error: { code: 'XX000', message: 'boom' } });
    await drain(gw, { action: 'status', device_id: DEV, secret: DSECRET });
    assert.ok(logs.length > 0 && logs.every((l) => !l.includes(DSECRET)));
  });
  const drainPresign = (o: Record<string, unknown> = {}) => ({
    action: 'presign', device_id: DEV, secret: DSECRET, task_id: TASK, sha256: SHA, ext: 'jpg', mime: 'image/jpeg', size: 800_000,
    device_captured_at: '2026-11-20T10:00:00Z', ...o,
  });
  it('the drained PUT is bound to a size and type, capped like evidence-upload (SEC-EF-1, fixed)', async () => {
    const { gw } = drainGw(okCheck, { drain_authorize_upload: { data: CASE, error: null } });
    const r = await drain(gw, drainPresign());
    assert.equal(r.status, 200);
    assert.equal(new URL(r.body.url as string).searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host;x-amz-content-sha256');
    assert.deepEqual(r.body.headers, { 'content-type': 'image/jpeg', 'x-amz-content-sha256': SHA });
    for (const [mime, cap] of [['image/jpeg', MAX_BYTES.image], ['application/pdf', MAX_BYTES.application], ['audio/mpeg', MAX_BYTES.audio], ['video/mp4', MAX_BYTES.video]] as const) {
      const big = drainGw(okCheck, { drain_authorize_upload: { data: CASE, error: null } });
      const t = await drain(big.gw, drainPresign({ mime, size: cap + 1 }));
      assert.equal(t.status, 413, mime);
      assert.deepEqual(big.calls, [], 'refused before the database');
    }
    for (const size of [undefined, 0, -1, 1.5, '100', 1e308]) {
      assert.equal((await drain(gw, drainPresign({ size }))).status, 400, String(size));
    }
  });
  it('the drained file type is allow-listed like evidence-upload; the extension never comes from the client (SEC-EF-1, fixed)', async () => {
    const { gw } = drainGw(okCheck, { drain_authorize_upload: { data: CASE, error: null } });
    for (const mime of [undefined, 'text/html', 'image/svg+xml', 'application/x-msdownload', 'application/javascript', 'constructor', '__proto__']) {
      const r = await drain(gw, drainPresign({ mime, ext: 'html' }));
      assert.equal(r.status, 400, String(mime));
    }
    const r = await drain(gw, drainPresign({ ext: 'html' }));
    assert.equal(r.status, 200);
    assert.equal(r.body.storage_path, `cases/${CASE}/tasks/${TASK}/${SHA}.jpg`);
  });
  it('drain body limit and malformed JSON', async () => {
    const { gw, calls } = drainGw(okCheck);
    assert.equal((await handleFieldDrain('POST', 'x'.repeat(1_000_001), gw, R2, NOW)).status, 400);
    assert.equal((await handleFieldDrain('POST', '{"action":', gw, R2, NOW)).status, 400);
    assert.deepEqual(calls, []);
  });
});

// ---------------------------------------------------------------------------------------------
// report-send
// ---------------------------------------------------------------------------------------------
const env = (o: Record<string, string>) => (k: string) => o[k];
const SMTP = { SMTP_USER: 'firm@gmail.com', SMTP_PASSWORD: 'abcd efgh ijkl mnop' };
function sendGw(o: { visible?: { status: string } | null | 'unauthorized' | 'error'; staff?: boolean } = {}) {
  const claims: string[] = [];
  const gw: SendGateway = {
    async visibleSend() { return o.visible === undefined ? null : o.visible; },
    async isStaff() { return o.staff ?? false; },
    async pendingSends() { claims.push('pending'); return []; },
    async setting() { return null; },
    async claim(id) { claims.push(`claim:${id}`); return { data: null, error: null }; },
    async reportFiles() { return []; },
    async download() { return null; },
    async complete() { return { error: null }; },
    async fail() { return { error: null }; },
    log() {},
  };
  return { gw, claims };
}
const noMail: Mailer = { async open() { throw new Error('no mail in tests'); } };

describe('SEC report-send: test-mode switch and callers', () => {
  it('SEND_MODE unset or a typo never becomes live', () => {
    assert.equal(readSendConfig(env({ ...SMTP })).ok, false, 'unset mode without SEND_TEST_TO refuses to start');
    const unset = readSendConfig(env({ ...SMTP, SEND_TEST_TO: 'dev@example.com' }));
    assert.ok(unset.ok && unset.config.mode === 'test');
    for (const mode of ['lve', 'production', 'true', '1', 'live;', 'l1ve', 'ｌｉｖｅ']) {
      assert.equal(readSendConfig(env({ ...SMTP, SEND_MODE: mode, SEND_TEST_TO: 'dev@example.com' })).ok, false, mode);
      assert.equal(readSendConfig(env({ ...SMTP, SEND_MODE: mode })).ok, false, mode);
    }
  });
  it('SEND_TEST_TO with several or injected addresses is refused', () => {
    for (const to of ['a@x.co,b@y.co', 'a@x.co\r\nb@y.co', 'a@x.co b@y.co', '<a@x.co>', 'a@x.co;b@y.co']) {
      assert.equal(readSendConfig(env({ ...SMTP, SEND_TEST_TO: to })).ok, false, to);
    }
  });
  it('test envelope: every recipient replaced, whatever the row holds', () => {
    const cfg = readSendConfig(env({ ...SMTP, SEND_TEST_TO: 'dev@example.com' }));
    assert.ok(cfg.ok);
    const row: ClaimedSend = {
      id: 'x', case_id: CASE, report_id: 'r', formats: [], to_addresses: ['claims@insurer.example', 'x@y.co'], cc_addresses: ['boss@insurer.example'],
      subject: `${TAG}\r\nBcc: evil@x.co`, body: 'b', attachment_name: 'IR', in_reply_to: null, references_ids: null, message_id: '<m@gmail.com>', case_ref: 'INV',
    };
    const e = buildEnvelope(cfg.config, row, []);
    assert.deepEqual(e.rcpt, ['dev@example.com']);
    const mime = buildMime(e.mail);
    assert.doesNotMatch(mime, /^Bcc:/m, 'subject line breaks cannot add headers');
  });
  it('live envelope: a recipient with an embedded command is rejected before SMTP', () => {
    const cfg = readSendConfig(env({ ...SMTP, SEND_MODE: 'live' }));
    assert.ok(cfg.ok);
    const row = {
      id: 'x', case_id: CASE, report_id: 'r', formats: [], to_addresses: ['claims@insurer.example>\r\nRCPT TO:<evil@x.co'], cc_addresses: [],
      subject: 's', body: 'b', attachment_name: 'IR', in_reply_to: null, references_ids: null, message_id: '<m@gmail.com>', case_ref: 'INV',
    };
    const e = buildEnvelope(cfg.config, row, []);
    assert.throws(() => buildMime(e.mail), /Invalid address/);
  });
  it('sweep: empty SEND_SECRET never matches (also an empty header); wrong secret 401', async () => {
    assert.equal(secretMatches('', ''), false);
    const cfg = readSendConfig(env({ ...SMTP, SEND_TEST_TO: 'dev@example.com', SEND_SECRET: '' }));
    const { gw, claims } = sendGw();
    const r = await handleReportSend({ method: 'POST', authorization: null, sendSecret: '', body: '{"action":"sweep"}' }, cfg, { gw, mailer: noMail }, () => {});
    assert.equal(r.status, 401);
    const cfg2 = readSendConfig(env({ ...SMTP, SEND_TEST_TO: 'dev@example.com', SEND_SECRET: 's3cret' }));
    const r2 = await handleReportSend({ method: 'POST', authorization: null, sendSecret: 's3creT', body: '{"action":"sweep"}' }, cfg2, { gw, mailer: noMail }, () => {});
    assert.equal(r2.status, 401);
    assert.deepEqual(claims, []);
  });
  it('sweep without the secret does not reveal whether sending is configured (SEC-EF-7, fixed)', async () => {
    const { gw } = sendGw();
    const r = await handleReportSend({ method: 'POST', authorization: null, sendSecret: null, body: '{"action":"sweep"}' }, readSendConfig(env({})), { gw, mailer: noMail }, () => {});
    assert.equal(r.status, 401);
  });
  it('send: no / malformed bearer → 401; row not visible (field user, other office) → 404; nothing claimed', async () => {
    const cfg = readSendConfig(env({ ...SMTP, SEND_TEST_TO: 'dev@example.com' }));
    const id = '6f000000-0000-4000-8000-000000000001';
    for (const authorization of [null, '', 'Basic abc', 'Bearer', 'Bearer a b']) {
      assert.equal(bearerToken(authorization), null);
      const { gw, claims } = sendGw({ visible: { status: 'queued' } });
      const r = await handleReportSend({ method: 'POST', authorization, sendSecret: null, body: JSON.stringify({ action: 'send', id }) }, cfg, { gw, mailer: noMail }, () => {});
      assert.equal(r.status, 401, String(authorization));
      assert.deepEqual(claims, []);
    }
    const deferred: Promise<unknown>[] = [];
    const hidden = sendGw({ visible: null });
    const r = await handleReportSend({ method: 'POST', authorization: 'Bearer x.y.z', sendSecret: null, body: JSON.stringify({ action: 'send', id }) }, cfg, { gw: hidden.gw, mailer: noMail }, (p) => deferred.push(p));
    assert.equal(r.status, 404);
    assert.equal(deferred.length, 0);
    const expired = sendGw({ visible: 'unauthorized' });
    assert.equal((await handleReportSend({ method: 'POST', authorization: 'Bearer x.y.z', sendSecret: null, body: JSON.stringify({ action: 'send', id }) }, cfg, { gw: expired.gw, mailer: noMail }, () => {})).status, 401);
  });
  it('mode: non-staff 403', async () => {
    const cfg = readSendConfig(env({ ...SMTP, SEND_TEST_TO: 'dev@example.com' }));
    const { gw } = sendGw({ staff: false });
    const r = await handleReportSend({ method: 'POST', authorization: 'Bearer x.y.z', sendSecret: null, body: '{"action":"mode"}' }, cfg, { gw, mailer: noMail }, () => {});
    assert.equal(r.status, 403);
  });
  it('oversized / malformed bodies and non-POST', async () => {
    const cfg = readSendConfig(env({ ...SMTP, SEND_TEST_TO: 'dev@example.com' }));
    const { gw } = sendGw();
    const call = (method: string, body: string) => handleReportSend({ method, authorization: 'Bearer x', sendSecret: null, body }, cfg, { gw, mailer: noMail }, () => {});
    assert.equal((await call('GET', '')).status, 405);
    assert.equal((await call('POST', 'x'.repeat(10_001))).status, 400);
    assert.equal((await call('POST', '{')).status, 400);
    assert.equal((await call('POST', '{"action":"send","id":"../x"}')).status, 400);
  });
});
