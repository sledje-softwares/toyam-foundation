// Fixtures for the text-assistant tests (assist-*.test.ts, report-assist*.test.ts): one template with every field
// type and shape, a judgement, files of this case and of another case, and a fake gateway / fetch.
import type { Fetch } from '../../../supabase/functions/_shared/assist/adapter.ts';
import type {
  CategoryRow, ChecklistRow, CommentRow, EvidenceRow, FieldRow, LabelRow, MatchRow, OcrRow, SectionCategoryRow, SectionRow, SuggestionRow,
  TaskRow, TemplateRow, ValueRow,
} from '../../../supabase/functions/_shared/assist/context.ts';
import { buildFiles, buildTemplateModel } from '../../../supabase/functions/_shared/assist/context.ts';
import type { CaseRow, DbErrorLike, Gateway, JudgementRow } from '../../../supabase/functions/_shared/assist/handler.ts';

export const CASE = '4a000000-0000-4000-8000-000000000001';
export const OTHER_CASE = '4a000000-0000-4000-8000-000000000099';
export const TPL = '4b000000-0000-4000-8000-000000000001';
export const JUDGEMENT = '4c000000-0000-4000-8000-000000000001';
export const ASSIST = '4d000000-0000-4000-8000-000000000001';
export const DRAFT = '4e000000-0000-4000-8000-000000000001';
export const USER = '4f000000-0000-4000-8000-000000000001';
export const ev = (n: number) => `5a000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const sec = (n: number) => `5b000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const fld = (n: number) => `5c000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const cat = (n: number) => `5d000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;

export const JUDGEMENT_JSON = {
  outcomes: [
    { key: 'recommended', label: 'Claim recommended', sets: { investigation_status: 'Recommended', repudiate_ground: null } },
    { key: 'repudiate', label: 'Repudiation recommended', sets: { investigation_status: 'Repudiate' } },
    { key: 'discretion', label: 'Left to insurer discretion', sets: { investigation_status: 'Insurer discretion', repudiate_ground: null } },
  ],
};

export const templateRow: TemplateRow = { id: TPL, judgement: JUDGEMENT_JSON, draft_prompt: 'Motor OD report for the RCU. Answer every trigger point.' };
export const sectionRows: SectionRow[] = [
  { id: sec(1), key: 'claim', title: 'Claim details', position: 1, guidance: null },
  { id: sec(2), key: 'spot', title: 'Spot visit', position: 2, guidance: 'What the investigator saw at the spot' },
  { id: sec(3), key: 'statements', title: 'Written statements', position: 3, guidance: null },
  { id: sec(4), key: 'conclusion', title: 'Conclusion', position: 4, guidance: null },
];
const f = (n: number, section: number, key: string, field_type: string, extra: Partial<FieldRow> = {}): FieldRow => ({
  id: fld(n), section_id: sec(section), key, label: key.replace(/_/g, ' '), field_type, source: 'office', is_required: false, options: [], help_text: null,
  position: n, assist_mode: field_type === 'long_text' ? 'format' : 'none', draft_enabled: true, text_shape: field_type === 'long_text' ? 'paragraphs' : null,
  text_markup: false, check_kind: null, check_group: null, ...extra,
});
export const fieldRows: FieldRow[] = [
  f(1, 1, 'insurer_claim_no', 'text', { draft_enabled: false, check_kind: 'claim_no', check_group: 'claim_no', source: 'intake' }),
  f(2, 1, 'policy_no', 'text', { draft_enabled: false, check_kind: 'policy_no', check_group: 'policy_no', source: 'intake' }),
  f(3, 1, 'reg_number', 'text', { check_kind: 'reg_no', check_group: 'vehicle_reg' }),
  f(4, 1, 'insured_name', 'text', { check_kind: 'name', check_group: 'insured_name' }),
  f(5, 1, 'date_of_loss', 'date', { check_kind: 'date', check_group: 'loss_date' }),
  f(6, 1, 'brief_remarks', 'long_text', { is_required: true }),
  f(7, 2, 'spot_observations', 'long_text', { text_shape: 'ordered_list' }),
  f(8, 3, 'statements', 'long_text', { text_shape: 'sections' }),
  f(9, 4, 'investigation_status', 'choice', { options: ['Recommended', 'Repudiate', 'Insurer discretion'] }),
  f(10, 4, 'repudiate_ground', 'text'),
  f(11, 4, 'final_conclusion', 'long_text', { text_markup: true }),
  f(12, 4, 'fir_lodged', 'boolean'),
  f(13, 4, 'claim_amount', 'currency'),
  f(14, 4, 'documents', 'multi_choice', { options: ['RC', 'DL', 'FIR'] }),
  f(15, 4, 'visit_at', 'datetime'),
  f(16, 4, 'odometer', 'number'),
  f(17, 1, 'chassis_no', 'text', { assist_mode: 'none', check_kind: 'chassis_no', check_group: 'chassis_no' }),
];
export const categoryRows: CategoryRow[] = [
  { id: cat(1), code: 'spot_photo', name: 'Spot photo' },
  { id: cat(2), code: 'rc_copy', name: 'RC copy' },
  { id: cat(3), code: 'id_document', name: 'ID document' },
];
export const sectionCategoryRows: SectionCategoryRow[] = [{ section_id: sec(2), category_id: cat(1), position: 1 }];
export const valueRows: ValueRow[] = [
  { field_id: fld(1), value: 'CLM/2026/0001', source: 'email_parser' },
  { field_id: fld(2), value: '3005/O/000000001/00/B00', source: 'email_parser' },
  { field_id: fld(3), value: 'MH12AB1234', source: 'email_parser' },
  { field_id: fld(4), value: 'Rajesh Kumar Sharma', source: 'email_parser' },
  { field_id: fld(13), value: '185000', source: 'office' },
];

export const evidenceRows: EvidenceRow[] = [
  { id: ev(2), case_id: CASE, evidence_type: 'document', relevance: 'relevant', withdrawn_at: null, server_received_at: '2026-11-20T10:05:00Z', original_filename: 'rc.pdf', task_id: null },
  { id: ev(1), case_id: CASE, evidence_type: 'photo', relevance: 'unreviewed', withdrawn_at: null, server_received_at: '2026-11-20T10:00:00Z', device_captured_at: '2026-11-20T09:58:00Z', task_id: 't1' },
  { id: ev(3), case_id: CASE, evidence_type: 'photo', relevance: 'unreviewed', withdrawn_at: '2026-11-21T00:00:00Z', server_received_at: '2026-11-20T10:10:00Z' },
  { id: ev(4), case_id: CASE, evidence_type: 'photo', relevance: 'not_relevant', withdrawn_at: null, server_received_at: '2026-11-20T10:11:00Z' },
  { id: ev(5), case_id: OTHER_CASE, evidence_type: 'photo', relevance: 'relevant', withdrawn_at: null, server_received_at: '2026-11-20T10:12:00Z' },
  { id: ev(6), case_id: CASE, evidence_type: 'photo', relevance: 'relevant', withdrawn_at: null, server_received_at: '2026-11-20T10:20:00Z' },
  { id: ev(7), case_id: CASE, evidence_type: 'note', relevance: 'unreviewed', withdrawn_at: null, server_received_at: '2026-11-20T10:21:00Z' },
  { id: ev(8), case_id: CASE, evidence_type: 'photo', relevance: 'relevant', withdrawn_at: null, deleted_at: '2026-12-08T00:00:00Z', server_received_at: '2026-11-20T10:22:00Z' },   // D80 deleted by its operator
];
export const labelRows: LabelRow[] = [
  { evidence_id: ev(1), category_id: cat(1), is_active: true, description: 'Front bumper damaged; car parked beside a wall.', created_at: '2026-11-20T10:01:00Z' },
  { evidence_id: ev(2), category_id: cat(2), is_active: true, description: 'RC copy of MH12AB1234.', created_at: '2026-11-20T10:06:00Z' },
  { evidence_id: ev(6), category_id: cat(1), is_active: true, description: 'Rear view of the vehicle.', created_at: '2026-11-20T10:21:00Z' },
];
export const commentRows: CommentRow[] = [{ evidence_id: ev(1), body: 'Taken at 10 am, owner present.', created_at: '2026-11-20T10:30:00Z' }];
export const ocrRows: OcrRow[] = [
  { evidence_id: ev(2), text: 'Registration No. MH12AB1234\nChassis MA3EUA61S00123456\nOwner Aadhaar 2345 6789 0123', is_current: true, page_no: 1 },
];
export const matchRows: MatchRow[] = [{ evidence_id: ev(2), field_id: fld(3) }];
export const suggestionRows: SuggestionRow[] = [
  { evidence_id: ev(2), field_id: fld(3), value: 'MH 12 AB 1234', status: 'pending' },
  { evidence_id: ev(2), field_id: fld(17), value: 'MA3EUA61S00123456', status: 'pending' },
];
export const checklistRows: ChecklistRow[] = [{ description: 'Spot photos', is_mandatory: true, status: 'captured', evidence_count: 2, position: 1 }];
export const taskRows: TaskRow[] = [{ id: 't1', title: 'Spot visit', status: 'completed' }, { id: 't2', title: 'Garage visit', status: 'pending' }];

export const judgementRow: JudgementRow = { id: JUDGEMENT, case_id: CASE, outcome_key: 'repudiate', notes: 'The damage does not match the narrated accident; the FIR was lodged 9 days late.' };

export function templateModel(values: ValueRow[] = valueRows) {
  return buildTemplateModel(templateRow, sectionRows, fieldRows, sectionCategoryRows, categoryRows, values);
}
export function fileModels() {
  return buildFiles(CASE, evidenceRows, labelRows, commentRows, ocrRows, matchRows, categoryRows, new Map(fieldRows.map((x) => [x.id, x.key])), taskRows);
}

// ------------------------------------------------------------------------------------------------
// Fake gateway

export interface FakeOptions {
  uid?: string | null;
  begin?: { data?: unknown; error?: DbErrorLike | null };
  caseRow?: CaseRow | null;
  template?: TemplateRow;
  fields?: FieldRow[];
  values?: ValueRow[];
  evidence?: EvidenceRow[];
  verdicts?: { pair_hash: string; verdict: string; reason: string | null }[];
  judgement?: JudgementRow | null;
  readError?: string;
  finishError?: DbErrorLike | null;
  markRunningError?: DbErrorLike | null;
  extraction?: Record<string, unknown>;
  ocr?: OcrRow[];
  comments?: CommentRow[];
}

export function fakeGateway(o: FakeOptions = {}) {
  const calls: { fn: string; args: unknown[] }[] = [];
  const logs: string[] = [];
  const ok = <T>(fn: string, data: T, ...args: unknown[]) => {
    calls.push({ fn, args });
    if (o.readError === fn) return Promise.resolve({ data: null, error: { code: 'XX000' } });
    return Promise.resolve({ data, error: null });
  };
  const gw: Gateway = {
    verifyCaller: () => Promise.resolve(o.uid === undefined ? USER : o.uid),
    begin: (p) => {
      calls.push({ fn: 'begin', args: [p] });
      const b = o.begin ?? { data: p.action === 'draft' ? { assist_id: ASSIST, draft_id: DRAFT } : p.action === 'crosscheck' ? { assist_id: ASSIST, names_allowed: true } : { assist_id: ASSIST } };
      return Promise.resolve({ data: b.data ?? null, error: b.error ?? null });
    },
    caseRow: (id) => ok('caseRow', o.caseRow === undefined ? { id, template_id: TPL, status: 'office_review' } : o.caseRow, id),
    template: (id) => ok('template', o.template ?? templateRow, id),
    sections: (id) => ok('sections', sectionRows, id),
    fields: (id) => ok('fields', o.fields ?? fieldRows, id),
    sectionCategories: (id) => ok('sectionCategories', sectionCategoryRows, id),
    categories: () => ok('categories', categoryRows),
    values: (id) => ok('values', o.values ?? valueRows, id),
    extraction: (id) => ok('extraction', [{ extracted: o.extraction ?? { insurer_claim_no: 'CLM/2026/0001', reg_number: 'MH-12-AB-1234', insured_name: 'राजेश कुमार शर्मा', date_of_loss: '05/11/2026' } }], id),
    suggestions: (id) => ok('suggestions', suggestionRows, id),
    verdicts: (id) => ok('verdicts', o.verdicts ?? [], id),
    acknowledgements: (id) => ok('acknowledgements', [], id),
    judgement: (id) => ok('judgement', o.judgement === undefined ? judgementRow : o.judgement, id),
    evidence: (id) => ok('evidence', o.evidence ?? evidenceRows, id),
    labels: (ids) => ok('labels', labelRows.filter((l) => ids.includes(l.evidence_id)), ids),
    comments: (id) => ok('comments', o.comments ?? commentRows, id),
    ocr: (ids) => ok('ocr', (o.ocr ?? ocrRows).filter((r) => ids.includes(r.evidence_id)), ids),
    matches: (id) => ok('matches', matchRows, id),
    checklist: (id) => ok('checklist', checklistRows, id),
    tasks: (id) => ok('tasks', taskRows, id),
    markRunning: (id) => {
      calls.push({ fn: 'markRunning', args: [id] });
      return Promise.resolve({ error: o.markRunningError ?? null });
    },
    finish: (id, result) => {
      calls.push({ fn: 'finish', args: [id, result] });
      return Promise.resolve({ error: o.finishError ?? null });
    },
    log: (m) => logs.push(m),
  };
  const finishes = () => calls.filter((c) => c.fn === 'finish').map((c) => c.args[1] as Record<string, unknown>);
  return { gw, calls, logs, finishes };
}

// ------------------------------------------------------------------------------------------------
// Fake fetch

export interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export type Responder = (sent: Sent, i: number) => { status: number; body: unknown; headers?: Record<string, string> } | 'hang' | 'throw';

export function fakeFetch(responder: Responder) {
  const sent: Sent[] = [];
  const fetch: Fetch = (url, init) => {
    const s: Sent = { url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> };
    sent.push(s);
    const r = responder(s, sent.length - 1);
    if (r === 'throw') return Promise.reject(new TypeError('network down'));
    if (r === 'hang') {
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    const h = new Map(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return Promise.resolve({ status: r.status, headers: { get: (n: string) => h.get(n.toLowerCase()) ?? null }, text: () => Promise.resolve(text) });
  };
  return { fetch, sent };
}

/** An Anthropic Messages API success body with `text` as the answer. */
export function anthropicOk(text: string, usage: Record<string, number> = { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 }) {
  return { status: 200, body: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], usage } };
}

/** The deferred background promises of a handler call. */
export function deferred() {
  const list: Promise<unknown>[] = [];
  return { defer: (p: Promise<unknown>) => { list.push(p); }, settle: () => Promise.all(list), list };
}
