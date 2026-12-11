// Supabase Edge Function `report-assist` (docs/17 Phase 2, D58–D69): Format, the formatter box, the cross-check with
// the name check, and the asynchronous judgement-driven draft of the whole report. Contract: ./README.md. Flow:
// ../_shared/assist/handler.ts.
//
//   POST /functions/v1/report-assist   Authorization: Bearer <staff user's access token>
//   body {action: 'format', case_id, field_key?, text, source: 'field' | 'box'}   → 200
//        {action: 'crosscheck', case_id}                                          → 200
//        {action: 'draft', case_id, judgement_id}                                 → 202 {draft_id}; result in report_drafts
//
// Every read and report_assist_begin run with the CALLER's JWT (RLS, the RPC's staff / scope / status / limit checks).
// The service-role key is read from the platform env and used only for report_draft_mark_running and
// report_assist_finish (execute granted to service_role only), never returned or logged. Provider keys
// (ANTHROPIC_API_KEY, TEXT_API_KEY, DRAFT_API_KEY) are never logged or returned. Logs: codes, ids, counts, latency.
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { readAssistConfig, describeConfig } from '../_shared/assist/config.ts';
import { type Gateway, handleReportAssist, MAX_BODY_BYTES, readBodyCapped, type Reply } from '../_shared/assist/handler.ts';
import type { Fetch } from '../_shared/assist/adapter.ts';
import { userBearer } from '../_shared/evidence-upload/logic.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const noSession = { persistSession: false, autoRefreshToken: false };
const service = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: noSession });
const config = readAssistConfig((k) => Deno.env.get(k));
console.log(`report-assist: ${describeConfig(config)}`);

const MAX_ROWS = 2000;

function gateway(authHeader: string): Gateway {
  const token = authHeader.replace(/^Bearer\s+/i, '');
  const caller = createClient(SUPABASE_URL, ANON_KEY, { auth: noSession, global: { headers: { Authorization: authHeader } } });
  return {
    async verifyCaller() {
      const { data, error } = await caller.auth.getUser(token);
      return error || !data.user ? null : data.user.id;
    },
    async begin(p) {
      const { data, error } = await caller.rpc('report_assist_begin', {
        p_case_id: p.caseId, p_action: p.action, p_field_key: p.fieldKey, p_judgement_id: p.judgementId,
      });
      return { data, error };
    },
    async caseRow(id) {
      const { data, error } = await caller.from('cases').select('id, template_id, status').eq('id', id).maybeSingle();
      return { data, error };
    },
    async template(id) {
      const { data, error } = await caller.from('case_templates').select('id, judgement, draft_prompt').eq('id', id).maybeSingle();
      return { data, error };
    },
    async sections(tid) {
      const { data, error } = await caller.from('case_template_sections').select('id, key, title, position, guidance').eq('template_id', tid).limit(MAX_ROWS);
      return { data, error };
    },
    async fields(tid) {
      const { data, error } = await caller
        .from('case_template_fields')
        .select('id, section_id, key, label, field_type, source, is_required, options, help_text, position, assist_mode, draft_enabled, text_shape, text_markup, check_kind, check_group')
        .eq('template_id', tid)
        .limit(MAX_ROWS);
      return { data, error };
    },
    async sectionCategories(tid) {
      const { data, error } = await caller
        .from('case_template_section_categories')
        .select('section_id, category_id, position, case_template_sections!inner(template_id)')
        .eq('case_template_sections.template_id', tid)
        .limit(MAX_ROWS);
      return { data: data?.map((r) => ({ section_id: r.section_id, category_id: r.category_id, position: r.position })) ?? null, error };
    },
    async categories() {
      const { data, error } = await caller.from('evidence_categories').select('id, code, name').limit(MAX_ROWS);
      return { data, error };
    },
    async values(caseId) {
      const { data, error } = await caller.from('case_field_values').select('field_id, value, source').eq('case_id', caseId).limit(MAX_ROWS);
      return { data, error };
    },
    async extraction(caseId) {
      const { data, error } = await caller
        .from('intake_extractions').select('extracted').eq('case_id', caseId).eq('status', 'confirmed').order('created_at', { ascending: false }).limit(1);
      return { data, error };
    },
    async suggestions(caseId) {
      const base = () => caller
        .from('field_suggestions').select('evidence_id, field_id, value, status, evidence!inner(case_id, withdrawn_at, deleted_at, relevance)')
        .eq('evidence.case_id', caseId).is('evidence.withdrawn_at', null).is('evidence.deleted_at', null).neq('evidence.relevance', 'not_relevant').neq('status', 'rejected')
        .limit(MAX_ROWS);
      // D86: not from recording parts cut away (cropped out / erased); a database without the column (42703): as before
      let res = await base().is('evidence.cropped_out_at', null);
      if (res.error?.code === '42703') res = await base();
      const { data, error } = res;
      return { data: data?.map((r) => ({ evidence_id: r.evidence_id, field_id: r.field_id, value: r.value, status: r.status })) ?? null, error };
    },
    async verdicts(caseId) {
      const { data, error } = await caller.from('name_match_verdicts').select('pair_hash, verdict, reason').eq('case_id', caseId).limit(MAX_ROWS);
      return { data, error };
    },
    async acknowledgements(caseId) {
      const { data, error } = await caller.from('crosscheck_acknowledgements').select('fingerprint').eq('case_id', caseId).limit(MAX_ROWS);
      return { data, error };
    },
    async judgement(id) {
      const { data, error } = await caller.from('case_judgements').select('id, case_id, outcome_key, notes').eq('id', id).maybeSingle();
      return { data, error };
    },
    async evidence(caseId) {
      const cols = 'id, case_id, evidence_type, relevance, withdrawn_at, deleted_at, server_received_at, device_captured_at, original_filename, task_id';
      const base = (c: string) => caller
        .from('evidence')
        .select(c)
        .eq('case_id', caseId).is('withdrawn_at', null).is('deleted_at', null).neq('relevance', 'not_relevant').neq('evidence_type', 'note');
      const order = (q: ReturnType<typeof base>) => q.order('server_received_at', { ascending: true }).order('id', { ascending: true }).limit(MAX_ROWS);
      // D86: recording parts cut away (cropped out / erased) are not in use; a database without the column (42703): as before
      const first = await order(base(`${cols}, cropped_out_at`).is('cropped_out_at', null));
      if (first.error?.code !== '42703') return { data: first.data as any, error: first.error };
      const { data, error } = await order(base(cols));
      return { data: data as any, error };
    },
    async labels(ids) {
      const base = 'evidence_id, category_id, is_active, description, transcript, transcript_en, source, created_at';
      // D84 columns; a database without 20261208600000 answers 42703: read the rest as before
      const first = await caller.from('evidence_labels').select(`${base}, intention_answered, intention_note`).in('evidence_id', ids).limit(MAX_ROWS * 4);
      if (first.error?.code !== '42703') return { data: first.data, error: first.error };
      const { data, error } = await caller.from('evidence_labels').select(base).in('evidence_id', ids).limit(MAX_ROWS * 4);
      return { data, error };
    },
    async comments(caseId) {
      const { data, error } = await caller.from('evidence_comments').select('evidence_id, body, created_at').eq('case_id', caseId).limit(MAX_ROWS * 4);
      return { data, error };
    },
    async ocr(ids) {
      const { data, error } = await caller.from('evidence_ocr').select('evidence_id, text, is_current, page_no').in('evidence_id', ids).eq('is_current', true).limit(MAX_ROWS * 2);
      return { data, error };
    },
    async matches(caseId) {
      const { data, error } = await caller
        .from('evidence_field_matches').select('evidence_id, field_id, evidence!inner(case_id)').eq('evidence.case_id', caseId).gte('score', 0.5).limit(MAX_ROWS * 4);
      return { data: data?.map((r) => ({ evidence_id: r.evidence_id, field_id: r.field_id })) ?? null, error };
    },
    async checklist(caseId) {
      const { data, error } = await caller.from('v_case_checklist').select('description, is_mandatory, status, evidence_count, position').eq('case_id', caseId).limit(MAX_ROWS);
      return { data, error };
    },
    async tasks(caseId) {
      const first = await caller.from('tasks').select('id, title, status, intention').eq('case_id', caseId).limit(MAX_ROWS);
      if (first.error?.code !== '42703') return { data: first.data, error: first.error };
      const { data, error } = await caller.from('tasks').select('id, title, status').eq('case_id', caseId).limit(MAX_ROWS);
      return { data, error };
    },
    async markRunning(draftId) {
      const { error } = await service.rpc('report_draft_mark_running', { p_draft_id: draftId });
      return { error };
    },
    async finish(assistId, result) {
      const { error } = await service.rpc('report_assist_finish', { p_assist_id: assistId, p_result: result });
      return { error };
    },
    log(msg) {
      console.log(`report-assist: ${msg}`);
    },
  };
}

function defer(p: Promise<unknown>) {
  // Keeps the draft alive after the 202 reply; without EdgeRuntime (plain Deno) it simply runs on.
  const guarded = p.catch((e) => console.error(`report-assist: background ${(e as Error).name}`));
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(guarded);
}

const providerFetch: Fetch = (url, init) => fetch(url, init);

Deno.serve(async (req) => {
  const auth = req.headers.get('Authorization') ?? '';
  // SEC-EF-4: the public anon / publishable key (which the gateway's verify_jwt accepts) is not a user.
  const hasAuth = userBearer(auth, [ANON_KEY, Deno.env.get('SUPABASE_PUBLISHABLE_KEY')]) !== null;
  let reply: Reply;
  try {
    // SEC-AS-3: read lazily (after the origin / method / bearer checks) and never more than MAX_BODY_BYTES.
    const body = req.method === 'POST' ? () => readBodyCapped(req.headers.get('content-length'), req.body, MAX_BODY_BYTES) : '';
    reply = await handleReportAssist(
      { method: req.method, origin: req.headers.get('Origin'), hasAuth, body },
      config,
      { gw: gateway(auth), fetch: providerFetch, defer },
    );
  } catch (e) {
    console.error(`report-assist: unexpected ${(e as Error).name}`);
    reply = { status: 500, body: { ok: false, error: { code: 'internal', message: 'Something went wrong. Try again later.' } } };
  }
  return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), {
    status: reply.status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(reply.headers ?? {}) },
  });
});
