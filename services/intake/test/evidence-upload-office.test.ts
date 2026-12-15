// evidence-upload, case scope (D92): files office staff add from their computer.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Gateway, handleEvidenceUpload } from '../../../supabase/functions/_shared/evidence-upload/handler.ts';
import { checkOfficeFile, OFFICE_MIME_EXT, parseOfficeRequest } from '../../../supabase/functions/_shared/evidence-upload/office.ts';
import { MAX_BYTES } from '../../../supabase/functions/_shared/evidence-upload/logic.ts';
import { canInline, derivedKeyMatches, evidenceKeyMatches } from '../../../supabase/functions/_shared/evidence-view/logic.ts';

const CASE = '3e500000-0000-4000-8000-000000000001';
const A = 'a1'.repeat(32), B = 'b2'.repeat(32), C = 'c3'.repeat(32), D = 'd4'.repeat(32);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const R2 = { accountId: 'acct', bucket: 'evidence', accessKeyId: 'AKID', secretAccessKey: 'TOPSECRETVALUE' };
const photo = (over: Record<string, unknown> = {}) => ({
  sha256: A, size: 4_000_000, mime: 'image/jpeg', copies: [{ width: 512, sha256: B, size: 40_000 }, { width: 1024, sha256: C, size: 150_000 }], ...over,
});
const body = (files: unknown[] = [photo()]) => ({ scope: 'case', case_id: CASE, files });

type Res = { data: unknown; error: { code?: string; message?: string } | null };
const run = async (b: unknown, res: Res = { data: { case_id: CASE, stored_sha256: [] }, error: null }, r2: typeof R2 | null = R2) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const gw: Gateway = {
    verifyCaller: async () => 'u-1',
    rpc: async (fn, args) => { calls.push({ fn, args }); return res; },
    logError: () => {},
  };
  const reply = await handleEvidenceUpload('POST', true, JSON.stringify(b), gw, r2, () => new Date('2026-12-15T12:00:00Z'));
  return { reply, calls, files: (reply.body.files ?? []) as Record<string, any>[], error: reply.body.error as { code: string; message: string } | undefined };
};

describe('evidence-upload case scope', () => {
  it('signs the original and its copies under the keys the database and evidence-view accept', async () => {
    const { reply, calls, files } = await run(body());
    assert.equal(reply.status, 200);
    assert.deepEqual(calls, [{ fn: 'office_upload_target', args: { p_case_id: CASE, p_sha256: [A] } }]);
    assert.equal(files[0].status, 'upload');
    assert.equal(files[0].storage_path, `cases/${CASE}/files/${A}.jpg`);
    assert.ok(evidenceKeyMatches(files[0].storage_path, { caseId: CASE, sha256: A }));
    assert.deepEqual(files[0].headers, { 'content-type': 'image/jpeg', 'x-amz-content-sha256': A });
    assert.deepEqual(files[0].copies.map((c: any) => c.width), [512, 1024]);
    assert.ok(derivedKeyMatches(files[0].copies[0].storage_path, { caseId: CASE, originalSha256: A, width: 512, copySha256: B }));
    assert.ok(!JSON.stringify(reply.body).includes(R2.secretAccessKey));
  });
  it('signs nothing for a file the case already holds', async () => {
    const { files } = await run(body([photo(), { sha256: D, size: 10, mime: 'application/pdf' }]), { data: { case_id: CASE, stored_sha256: [A] }, error: null });
    assert.deepEqual(files.map((f) => f.status), ['already_stored', 'upload']);
    assert.equal(files[0].url, undefined);
  });
  it('passes the database refusal on and signs nothing', async () => {
    for (const code of ['42501', '55000']) {
      const { reply, files, error } = await run(body(), { data: null, error: { code, message: 'This case is closed or cancelled, so it takes no new files' } });
      assert.equal(reply.status, 403);
      assert.equal(files.length, 0);
      assert.match(error!.message, /closed or cancelled/);
    }
    assert.equal((await run(body(), { data: null, error: { code: '57014', message: 'x' } })).reply.status, 502);
    assert.equal((await run(body(), { data: null, error: null })).reply.status, 502);
    assert.equal((await run(body(), undefined, null)).reply.status, 503);
  });
  it('takes Word and Excel for download only, within the document cap', () => {
    const r = checkOfficeFile('f', DOCX, 1000);
    assert.ok(r.ok && r.ext === 'docx' && r.mime === DOCX);
    const big = checkOfficeFile('f', DOCX, MAX_BYTES.application + 1);
    assert.ok(!big.ok && big.code === 'file_too_large');
    assert.equal(canInline(DOCX), false);
    for (const ext of Object.values(OFFICE_MIME_EXT)) assert.match(ext, /^[a-z0-9]{1,8}$/);
  });
  it('refuses other types, repeats, and copies a file does not take', () => {
    const problems: [unknown[], string][] = [
      [[], 'files'],
      [Array.from({ length: 31 }, (_, i) => photo({ sha256: String(i).padStart(64, '0') })), 'files'],
      [[photo({ mime: 'text/html' })], 'files[0].mime'],
      [[photo({ mime: 'image/svg+xml' })], 'files[0].mime'],
      [[photo(), photo()], 'files[1].sha256'],
      [[photo({ mime: 'application/pdf' })], 'files[0].copies'],
      [[photo({ mime: 'video/mp4', copies: [{ width: 1024, sha256: B, size: 1 }] })], 'files[0].copies[0].width'],
      [[photo({ copies: [{ width: 512, sha256: B, size: 1 }, { width: 512, sha256: C, size: 1 }] })], 'files[0].copies[1].width'],
      [[photo({ copies: [{ width: 512, sha256: B, size: 4 * 1024 * 1024 }] })], 'files[0].copies[0].size'],
    ];
    for (const [files, field] of problems) {
      const r = parseOfficeRequest(body(files));
      assert.equal(!r.ok && r.failure.error.field, field);
    }
  });
});
