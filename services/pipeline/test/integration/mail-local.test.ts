// D77 mail analysis end to end on the LOCAL Supabase stack with a fake model (nothing leaves the machine):
// intake_ingest attaches a new insurer mail with two attachments to a seeded case -> the job is queued and the
// per-file label jobs are held -> the mail source runs one call -> labels, suggestions, usage row, label jobs
// skipped, job done. Run under the shared lock:
//
//   flock /tmp/toyam-localdb.lock -c 'SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SERVICE_ROLE_KEY=<local key> \
//     npx -y node@22.22.1 --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test test/integration/mail-local.test.ts'
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseMailDb, mailAnalysisSource } from '../../src/mail/index.ts';
import type { MailModel, MailRequest } from '../../src/mail/model.ts';
import { memoryLogger } from '../../src/log.ts';

const URL_ = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const skip = !URL_ || !KEY || !/^http:\/\/(127\.0\.0\.1|localhost)/.test(URL_) ? 'needs SUPABASE_URL (local stack only) and SUPABASE_SERVICE_ROLE_KEY' : false;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(64);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  b[40] = Math.floor(Math.random() * 255);
  b[41] = Math.floor(Math.random() * 255);
  return b;
}

describe('mail analysis on the local stack (fake model)', { skip }, () => {
  let sb: SupabaseClient;
  let caseId = '';
  let emailId = '';
  const requests: MailRequest[] = [];

  before(async () => {
    sb = createClient(URL_ as string, KEY as string, { auth: { persistSession: false } });
    // other queued mail jobs (seed mails, whose files are not in storage) are out of this test's way
    const skipped = await sb.rpc('skip_pending_email_analysis', { p_reason: 'integration test' });
    assert.equal(skipped.error, null, JSON.stringify(skipped.error));
    const { data: c, error } = await sb.from('cases').select('id, insurer_id, insurer_claim_no, status')
      .not('insurer_claim_no', 'is', null).in('status', ['assigned', 'field_in_progress', 'intake_confirmed']).limit(1).single();
    assert.equal(error, null, JSON.stringify(error));
    caseId = c.id;
    const run = randomUUID();
    const files = [
      { filename: 'Front View_2026.png', bytes: png(800, 600) },
      { filename: 'scan-letter.png', bytes: png(1200, 900) },
    ];
    const attachments = [];
    for (const f of files) {
      const path = `emails/it-${run}/${f.filename}`;
      const up = await sb.storage.from('email-raw').upload(path, f.bytes, { contentType: 'image/png' });
      assert.equal(up.error, null, JSON.stringify(up.error));
      attachments.push({ filename: f.filename, mime_type: 'image/png', size_bytes: f.bytes.length, storage_path: path, sha256: sha(f.bytes), evidence: true });
    }
    const ing = await sb.rpc('intake_ingest', { p: {
      message_id: `it-mail-${run}@insurer.example`, from_address: 'claims@insurer.example', subject: 'Re: claim',
      body_text: 'Please verify the FIR lodged at Sector 5 police station and photograph the chassis number. Aadhaar 2345 6789 0123.',
      received_at: new Date().toISOString(), insurer_id: c.insurer_id, claim_no: c.insurer_claim_no, action: 'review',
      classification: 'other', attachments,
    } });
    assert.equal(ing.error, null, JSON.stringify(ing.error));
    assert.equal(ing.data.result, 'attached');
    emailId = ing.data.email_id;
  });

  test('queued with the label jobs held, then one call labels, suggests and finishes', async () => {
    const { data: job } = await sb.from('email_analysis_jobs').select('id, status').eq('email_id', emailId).single();
    assert.equal(job.status, 'queued');
    const { data: ev } = await sb.from('evidence').select('id, original_filename, email_attachments!inner(email_id)')
      .eq('email_attachments.email_id', emailId);
    assert.equal(ev?.length, 2);
    const unlabelled = ev!.find((e: { original_filename: string }) => e.original_filename === 'scan-letter.png')!;
    const held = await sb.from('processing_jobs').select('run_after, status').eq('evidence_id', unlabelled.id).eq('stage', 'label').single();
    assert.equal(held.data.status, 'queued');
    assert.equal(held.data.run_after, 'infinity');

    const model: MailModel = {
      provider: 'anthropic', model: 'claude-haiku-5-5',
      async call(req) {
        requests.push(req);
        const ins = (req.content[req.content.length - 1] as { text: string }).text;
        const n = Number(ins.match(/Label files (\d+)/)?.[1]);
        return {
          text: JSON.stringify({
            files: Number.isFinite(n) ? [{ n, labels: [{ code: 'other', confidence: 0.7 }], needs_detail: true, detail_reason: 'letter text', description: 'A typed letter.' }] : [],
            suggestions: [
              { action: 'Collect the FIR copy from Sector 5 police station', reason: 'Mail: "FIR lodged at Sector 5 police station"', category: null, duplicate_of: null },
              { action: 'Photograph the chassis number', reason: 'Mail asks for the chassis number', category: null, duplicate_of: null },
            ],
          }),
          usage: { input_tokens: 1200, cached_tokens: 0, cache_write_tokens: 3000, output_tokens: 250 }, stopReason: 'end_turn', latencyMs: 3,
        };
      },
    };
    const src = mailAnalysisSource({ db: createSupabaseMailDb(sb), model, workerId: 'it-mail' });
    const r = await src.runOnce({ deadline: Date.now() + 120_000, signal: new AbortController().signal, log: memoryLogger() });
    assert.ok(r.worked >= 1);
    assert.equal(requests.length, 1);
    assert.doesNotMatch(JSON.stringify(requests[0].content[0]), /2345 6789 0123/);

    const after = await sb.from('email_analysis_jobs').select('status, calls, files_labelled, suggestions').eq('email_id', emailId).single();
    assert.deepEqual([after.data.status, after.data.calls, after.data.files_labelled, after.data.suggestions], ['done', 1, [unlabelled.id], 2]);
    const labels = await sb.from('evidence_labels').select('source, model, description').eq('evidence_id', unlabelled.id).eq('is_active', true);
    assert.deepEqual(labels.data, [{ source: 'llm', model: 'anthropic/claude-haiku-5-5', description: 'A typed letter.' }]);
    const lj = await sb.from('processing_jobs').select('status, last_error').eq('evidence_id', unlabelled.id).eq('stage', 'label').single();
    assert.deepEqual(lj.data, { status: 'skipped', last_error: 'labelled_by_mail_analysis' });
    const sugg = await sb.from('mail_field_suggestions').select('action, decision, case_id, model, prompt_version').eq('email_id', emailId).order('position');
    assert.equal(sugg.data?.length, 2);
    assert.deepEqual(sugg.data![0], { action: 'Collect the FIR copy from Sector 5 police station', decision: null, case_id: caseId,
      model: 'anthropic/claude-haiku-5-5', prompt_version: 'mail-v1' });
    const mc = await sb.from('model_calls').select('feature, ok, cost_usd').eq('feature', 'mail_analysis').eq('case_id', caseId);
    assert.equal(mc.data?.length, 1);
    assert.ok(Number(mc.data![0].cost_usd) > 0);
  });
});
