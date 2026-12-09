// Request flow of the `report-assist` edge function (docs/17 "Edge function report-assist contract") against an
// injected gateway, so it is tested from Node with fakes. The Deno entry point (../../report-assist/index.ts) wires:
//   - every read and `report_assist_begin` to a supabase-js client carrying the CALLER's JWT (RLS and the RPC's
//     staff / scope / status / limit checks decide; field users are refused there, rule 4);
//   - `report_draft_mark_running` / `report_assist_finish` to the service role, server-side only (never returned).
// Untrusted text is redacted (D66), escaped and delimited before any provider call; outputs are text / JSON only and
// validated. Logs carry codes, ids, counts and latency, never text or keys.
import { crosscheck, type Finding, MAX_NAME_PAIRS_PER_CALL, type NameVerdict } from '../crosscheck/index.ts';
import { sha256Hex } from '../crosscheck/index.ts';
import { utf8Length } from '../text-safe.ts';
import { createAdapter, type Fetch, type TextResult, type Usage } from './adapter.ts';
import { buildBundle, type ChecklistItem } from './bundle.ts';
import { buildCheckInputs, identifierCandidates, readExtraction } from './checks.ts';
import type { AssistConfig } from './config.ts';
import {
  allFields, buildFiles, buildTaskIntentions, buildTemplateModel, type CategoryRow, type ChecklistRow, type CommentRow, type EvidenceRow, type FieldRow, type LabelRow,
  type MatchRow, type OcrRow, type SectionCategoryRow, type SectionRow, type SuggestionRow, type TaskRow, type TemplateModel, type TemplateRow,
  type ValueRow,
} from './context.ts';
import { prepareDraft, runDraft } from './draft.ts';
import { type FormatTarget, prepareFormat, readFormatAnswer, retryFormat } from './format.ts';
import { prepareNames, readNameAnswer } from './name-match.ts';
import { costUsd, sumUsage } from './prices.ts';
import { ASSIST_PROMPT_VERSION } from './prompts.ts';
import { isRecord, isUuid } from './text.ts';

export const MAX_BODY_BYTES = 32 * 1024;

/**
 * SEC-AS-3: the request body, read only up to `max` bytes. null when it is longer: a Content-Length above the cap is
 * refused before anything is read, and a stream (chunked, or a lying Content-Length) is cancelled at the cap, so a
 * caller cannot make the isolate buffer a large body.
 */
export async function readBodyCapped(contentLength: string | null, stream: ReadableStream<Uint8Array> | null, max = MAX_BODY_BYTES): Promise<string | null> {
  if (contentLength !== null && /^\s*\d+\s*$/.test(contentLength) && Number(contentLength) > max) {
    await stream?.cancel().catch(() => undefined);
    return null;
  }
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export interface DbErrorLike {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}
type Q<T> = Promise<{ data: T | null; error: DbErrorLike | null }>;

export interface JudgementRow {
  id: string;
  case_id: string;
  outcome_key: string;
  notes: string;
}
export interface CaseRow {
  id: string;
  template_id: string | null;
  status: string;
}

export interface Gateway {
  /** auth.getUser with the bearer token: the user id, or null when the session is not valid. */
  verifyCaller(): Promise<string | null>;
  /** report_assist_begin under the caller's JWT. */
  begin(p: { caseId: string; action: 'format' | 'crosscheck' | 'draft'; fieldKey: string | null; judgementId: string | null }): Q<unknown>;
  // Reads with the caller's JWT (RLS):
  caseRow(caseId: string): Q<CaseRow>;
  template(templateId: string): Q<TemplateRow>;
  sections(templateId: string): Q<SectionRow[]>;
  fields(templateId: string): Q<FieldRow[]>;
  sectionCategories(templateId: string): Q<SectionCategoryRow[]>;
  categories(): Q<CategoryRow[]>;
  values(caseId: string): Q<ValueRow[]>;
  /** Confirmed intake extraction(s) of the case, newest first. */
  extraction(caseId: string): Q<{ extracted: unknown }[]>;
  suggestions(caseId: string): Q<SuggestionRow[]>;
  verdicts(caseId: string): Q<{ pair_hash: string; verdict: string; reason: string | null }[]>;
  acknowledgements(caseId: string): Q<{ fingerprint: string }[]>;
  judgement(judgementId: string): Q<JudgementRow>;
  evidence(caseId: string): Q<EvidenceRow[]>;
  labels(evidenceIds: string[]): Q<LabelRow[]>;
  comments(caseId: string): Q<CommentRow[]>;
  ocr(evidenceIds: string[]): Q<OcrRow[]>;
  matches(caseId: string): Q<MatchRow[]>;
  checklist(caseId: string): Q<ChecklistRow[]>;
  tasks(caseId: string): Q<TaskRow[]>;
  // Service role (server-side only):
  markRunning(draftId: string): Promise<{ error: DbErrorLike | null }>;
  finish(assistId: string, result: Record<string, unknown>): Promise<{ error: DbErrorLike | null }>;
  /** Codes / ids / counts only. */
  log(msg: string): void;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

export interface Deps {
  gw: Gateway;
  fetch: Fetch;
  /** Keeps a promise alive after the reply (EdgeRuntime.waitUntil). */
  defer: (p: Promise<unknown>) => void;
  now?: () => Date;
}

export interface AssistRequest {
  method: string;
  /** Origin header (browser calls); null for server-side callers. */
  origin: string | null;
  /** A user's bearer token is present (not the anon / publishable key). */
  hasAuth: boolean;
  /** The body, or a reader called only after the cheap checks (null = over MAX_BODY_BYTES; SEC-AS-3). */
  body: string | (() => Promise<string | null>);
}

// ------------------------------------------------------------------------------------------------
// Errors

const MESSAGES: Record<string, [number, string]> = {
  bad_request: [400, 'The request is not valid.'],
  unauthorized: [401, 'Sign in again.'],
  forbidden: [403, 'You cannot use the writing assistant on this case.'],
  not_formattable: [403, 'This field has no Format.'],
  report_locked: [403, 'The report cannot be changed in this status.'],
  not_found: [404, 'Case or field not found.'],
  method_not_allowed: [405, 'Use POST.'],
  judgement_required: [409, 'Record a judgement before drafting the report.'],
  judgement_changed: [409, 'The judgement has changed. Reload and draft again.'],
  draft_running: [409, 'A draft of this report is already running.'],
  draft_unavailable: [409, 'This report template has no AI draft.'],
  too_large: [413, 'The text is too long.'],
  rate_limited: [429, 'Too many requests. Wait a moment and try again.'],
  budget_exhausted: [429, 'The monthly AI budget is used up. Ask an admin.'],
  internal: [500, 'Something went wrong. Try again later.'],
  upstream_error: [502, 'The writing assistant did not answer properly. Try again.'],
  assist_disabled: [503, 'The writing assistant is switched off.'],
  upstream_timeout: [504, 'The writing assistant took too long. Try again.'],
};

function fail(code: string, extra: Record<string, unknown> = {}, headers?: Record<string, string>): Reply {
  const [status, message] = MESSAGES[code] ?? MESSAGES.internal;
  return { status, body: { ok: false, error: { code: MESSAGES[code] ? code : 'internal', message, ...extra } }, ...(headers ? { headers } : {}) };
}

const BEGIN_CODES = [
  'forbidden', 'not_found', 'not_formattable', 'report_locked', 'judgement_required', 'judgement_changed', 'draft_running',
  'draft_unavailable', 'rate_limited', 'budget_exhausted', 'bad_request', 'too_large', 'assist_disabled',
];

function parseDetail(e: { details?: unknown; detail?: unknown }): Record<string, unknown> {
  const d = e.details ?? e.detail;
  if (isRecord(d)) return d;
  if (typeof d !== 'string' || !d.trim().startsWith('{')) return {};
  try {
    const v: unknown = JSON.parse(d);
    return isRecord(v) ? v : {};
  } catch {
    return {};
  }
}

/** The contract code of a report_assist_begin refusal (hint, message token, returned {error}, SQLSTATE fallback). */
export function mapBeginError(e: DbErrorLike | Record<string, unknown>, now: () => Date = () => new Date()): Reply {
  const r = e as Record<string, unknown>;
  // The contract code is the exception MESSAGE (or `error` of a jsonb refusal); the hint is a human sentence.
  const candidates = [r.error, r.message, r.hint].filter((x): x is string => typeof x === 'string');
  let code: string | null = null;
  for (const c of candidates) {
    const t = c.trim();
    const hit = BEGIN_CODES.find((k) => t === k || t.startsWith(`${k}:`) || new RegExp(`(^|[^a-z_])${k}([^a-z_]|$)`).test(t));
    if (hit) { code = hit; break; }
  }
  const sql = typeof r.code === 'string' ? r.code : '';
  if (!code) {
    if (sql === 'PGRST301' || sql === 'PGRST302' || sql === 'PGRST303') return fail('unauthorized');
    code = sql === '42501' ? 'forbidden' : sql === 'P0002' ? 'not_found' : sql === '22023' ? 'bad_request' : sql === '55000' ? 'report_locked'
      : sql === 'RA429' || sql === '54000' ? 'rate_limited' : 'internal';
  }
  const detail = parseDetail(r);
  const extra: Record<string, unknown> = {};
  if (code === 'draft_running' && isUuid(detail.draft_id ?? r.draft_id)) extra.draft_id = detail.draft_id ?? r.draft_id;
  let headers: Record<string, string> | undefined;
  if (code === 'rate_limited' || code === 'budget_exhausted') {
    // which limit was hit and when it resets (from config/assist-limits.yaml, enforced by report_assist_begin)
    const limit = detail.limit ?? r.limit;
    if (typeof limit === 'string' && /^[a-z_]{1,40}$/.test(limit)) extra.limit = limit;
    const resetRaw = detail.reset_at ?? r.reset_at;
    const reset = typeof resetRaw === 'string' ? Date.parse(resetRaw) : NaN;
    if (Number.isFinite(reset)) extra.reset_at = new Date(reset).toISOString();
    let ra = Number(detail.retry_after ?? r.retry_after);
    if (!(Number.isFinite(ra) && ra > 0) && Number.isFinite(reset)) ra = (reset - now().getTime()) / 1000;
    if (Number.isFinite(ra) && ra > 0) {
      const s = Math.min(2_678_400, Math.ceil(ra));
      headers = { 'Retry-After': String(s) };
      extra.retry_after = s;
    }
  }
  return fail(code, extra, headers);
}

/** A successful begin: {assist_id, draft_id?}; a jsonb refusal ({error: code}) → Reply. */
function readBegin(data: unknown, needDraft: boolean): { assistId: string; draftId: string | null } | Reply {
  const d = isRecord(data) ? data : null;
  if (d && (typeof d.error === 'string' || d.ok === false)) return mapBeginError(d);
  if (!d || !isUuid(d.assist_id)) return fail('internal');
  if (needDraft && !isUuid(d.draft_id)) return fail('internal');
  return { assistId: d.assist_id, draftId: isUuid(d.draft_id) ? d.draft_id : null };
}

const isReply = (x: unknown): x is Reply => isRecord(x) && typeof x.status === 'number' && isRecord(x.body);

// ------------------------------------------------------------------------------------------------
// Request parsing

const FIELD_KEY = /^[a-z][a-z0-9_]{0,80}$/;

type Parsed =
  | { action: 'format'; caseId: string; fieldKey: string | null; text: string; source: 'field' | 'box' }
  | { action: 'crosscheck'; caseId: string }
  | { action: 'draft'; caseId: string; judgementId: string };

function parseBody(body: string, caps: AssistConfig['caps']): Parsed | Reply {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return fail('bad_request');
  }
  if (!isRecord(j) || typeof j.action !== 'string') return fail('bad_request');
  if (!isUuid(j.case_id)) return fail('bad_request');
  const caseId = (j.case_id as string).toLowerCase();
  switch (j.action) {
    case 'format': {
      if (j.source !== 'field' && j.source !== 'box') return fail('bad_request');
      const fk = j.field_key;
      if (fk !== undefined && fk !== null && (typeof fk !== 'string' || !FIELD_KEY.test(fk))) return fail('bad_request');
      if (j.source === 'field' && typeof fk !== 'string') return fail('bad_request');
      if (typeof j.text !== 'string') return fail('bad_request');
      if (!j.text.trim()) return fail('bad_request');
      if (j.text.length > caps.format) return fail('too_large');
      return { action: 'format', caseId, fieldKey: typeof fk === 'string' ? fk : null, text: j.text, source: j.source };
    }
    case 'crosscheck':
      return { action: 'crosscheck', caseId };
    case 'draft':
      if (!isUuid(j.judgement_id)) return fail('bad_request');
      return { action: 'draft', caseId, judgementId: (j.judgement_id as string).toLowerCase() };
    default:
      // includes `name_match`: an internal step of crosscheck, not callable on its own
      return fail('bad_request');
  }
}

// ------------------------------------------------------------------------------------------------
// CORS (web origins only)

export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> | null {
  if (!origin) return {};
  if (!allowed.includes(origin.replace(/\/+$/, ''))) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

// ------------------------------------------------------------------------------------------------
// Context loading (caller's JWT)

async function must<T>(gw: Gateway, what: string, q: Q<T>): Promise<T | Reply> {
  const r = await q;
  if (r.error) {
    gw.log(`${what} read failed: ${r.error.code ?? 'unknown'}`);
    const c = r.error.code ?? '';
    return c === 'PGRST301' || c === 'PGRST302' || c === 'PGRST303' ? fail('unauthorized') : fail('internal');
  }
  return (r.data ?? ([] as unknown)) as T;
}

interface CaseTemplate {
  caseRow: CaseRow;
  template: TemplateModel;
  fieldKeyById: Map<string, string>;
  categories: CategoryRow[];
}

async function loadTemplate(gw: Gateway, caseId: string): Promise<CaseTemplate | Reply> {
  const c = await gw.caseRow(caseId);
  if (c.error) return must(gw, 'case', Promise.resolve(c)) as Promise<Reply>;
  if (!c.data || !c.data.template_id) return fail('not_found');
  const tid = c.data.template_id;
  const [tpl, sections, fields, sc, cats, values] = await Promise.all([
    must(gw, 'template', gw.template(tid)),
    must(gw, 'sections', gw.sections(tid)),
    must(gw, 'fields', gw.fields(tid)),
    must(gw, 'section categories', gw.sectionCategories(tid)),
    must(gw, 'categories', gw.categories()),
    must(gw, 'values', gw.values(caseId)),
  ]);
  for (const x of [tpl, sections, fields, sc, cats, values]) if (isReply(x)) return x;
  if (!isRecord(tpl) || typeof (tpl as TemplateRow).id !== 'string') return fail('not_found');
  const fieldRows = fields as FieldRow[];
  return {
    caseRow: c.data,
    template: buildTemplateModel(tpl as TemplateRow, sections as SectionRow[], fieldRows, sc as SectionCategoryRow[], cats as CategoryRow[], values as ValueRow[]),
    fieldKeyById: new Map(fieldRows.map((f) => [f.id, f.key])),
    categories: cats as CategoryRow[],
  };
}

interface CheckContext {
  extraction: Record<string, string>;
  suggestions: SuggestionRow[];
  cached: Map<string, NameVerdict>;
  acknowledged: string[];
}

async function loadCheckContext(gw: Gateway, caseId: string): Promise<CheckContext | Reply> {
  const [ext, sug, ver, ack] = await Promise.all([
    must(gw, 'extraction', gw.extraction(caseId)),
    must(gw, 'suggestions', gw.suggestions(caseId)),
    must(gw, 'verdicts', gw.verdicts(caseId)),
    must(gw, 'acknowledgements', gw.acknowledgements(caseId)),
  ]);
  for (const x of [ext, sug, ver, ack]) if (isReply(x)) return x;
  const cached = new Map<string, NameVerdict>();
  for (const v of ver as { pair_hash: string; verdict: string; reason: string | null }[]) {
    if (v.verdict === 'same' || v.verdict === 'different' || v.verdict === 'unsure') cached.set(v.pair_hash, { verdict: v.verdict, reason: v.reason ?? '' });
  }
  const extRows = ext as { extracted: unknown }[];
  return {
    extraction: readExtraction(extRows[0]?.extracted),
    suggestions: sug as SuggestionRow[],
    cached,
    acknowledged: (ack as { fingerprint: string }[]).map((a) => a.fingerprint),
  };
}

// ------------------------------------------------------------------------------------------------
// Usage rows

function usageResult(provider: string, model: string, usages: Usage[], latencyMs: number): Record<string, unknown> {
  const u = sumUsage(usages);
  return {
    provider,
    model,
    prompt_version: ASSIST_PROMPT_VERSION,
    input_tokens: u.input_tokens,
    cached_tokens: u.cached_tokens,
    cache_write_tokens: u.cache_write_tokens,
    output_tokens: u.output_tokens,
    cost_usd: costUsd(provider, model, usages),
    latency_ms: Math.max(0, Math.round(latencyMs)),
  };
}

async function finishOrLog(gw: Gateway, assistId: string, result: Record<string, unknown>): Promise<boolean> {
  try {
    const { error } = await gw.finish(assistId, result);
    if (error) {
      gw.log(`finish failed: ${error.code ?? 'unknown'} assist ${assistId}`);
      return false;
    }
    return true;
  } catch (e) {
    gw.log(`finish threw: ${(e as Error).name} assist ${assistId}`);
    return false;
  }
}

/** Provider failure → contract error code (synchronous actions). */
function providerFailure(r: Extract<TextResult, { ok: false }>): string {
  if (r.code === 'timeout') return 'upstream_timeout';
  if (r.code === 'disabled') return 'assist_disabled';
  return 'upstream_error';
}

// ------------------------------------------------------------------------------------------------
// Actions

async function doFormat(p: Extract<Parsed, { action: 'format' }>, uid: string, cfg: AssistConfig, deps: Deps): Promise<Reply> {
  const { gw } = deps;
  if (cfg.format.disabled) return fail('assist_disabled');
  const b = await gw.begin({ caseId: p.caseId, action: 'format', fieldKey: p.fieldKey, judgementId: null });
  if (b.error) return mapBeginError(b.error, deps.now);
  const begun = readBegin(b.data, false);
  if (isReply(begun)) return begun;
  const { assistId } = begun;
  const adapter = createAdapter(cfg.format, deps.fetch);
  const closeWith = async (code: string, extra: Record<string, unknown> = {}) => {
    await finishOrLog(gw, assistId, { ok: false, error_code: code, ...usageResult(adapter.provider, adapter.model, [], 0), redactions: 0, ...extra });
    return fail(code);
  };

  // The target field's shape (caller's JWT). Box without a field: plain paragraphs.
  let target: FormatTarget = { key: null, label: null, shape: 'paragraphs', markup: false };
  if (p.fieldKey) {
    const t = await loadTemplate(gw, p.caseId);
    if (isReply(t)) return closeWith(t.body.error && isRecord(t.body.error) ? String(t.body.error.code) : 'internal');
    const f = allFields(t.template).find((x) => x.key === p.fieldKey);
    if (!f) return closeWith('not_found');
    if (f.assist !== 'format') return closeWith('not_formattable');
    target = { key: f.key, label: f.label, shape: f.shape ?? 'paragraphs', markup: f.markup };
  }

  const prepared = prepareFormat(p.text, target, cfg.textTimeoutMs);
  const usages: Usage[] = [];
  let latency = 0;
  let model = adapter.model;
  let answer: ReturnType<typeof readFormatAnswer> | null = null;
  let req = prepared.request;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await adapter.complete(req);
    usages.push(r.usage);
    latency += r.latencyMs;
    if (!r.ok) {
      gw.log(`format provider ${adapter.provider} failed: ${r.code}${r.status ? ' ' + r.status : ''} assist ${assistId}`);
      const code = providerFailure(r);
      await finishOrLog(gw, assistId, { ok: false, error_code: code, ...usageResult(adapter.provider, model, usages, latency), redactions: prepared.redactions });
      return fail(code);
    }
    model = r.model;
    answer = readFormatAnswer(r.text, target);
    if (answer.ok || attempt === 2) break;
    req = retryFormat(prepared, r.text, answer.error);
  }
  if (!answer || !answer.ok) {
    await finishOrLog(gw, assistId, { ok: false, error_code: 'invalid_output', ...usageResult(adapter.provider, model, usages, latency), redactions: prepared.redactions });
    return fail('upstream_error');
  }
  const redactions = prepared.redactions + answer.redactions;
  const finished = await finishOrLog(gw, assistId, {
    ok: true, ...usageResult(adapter.provider, model, usages, latency), redactions, output_sha256: answer.sha256,
  });
  // Without the usage row the saved text could not be traced (D62): do not hand out text that cannot be accepted.
  if (!finished) return fail('internal');
  gw.log(`format ok assist ${assistId} user ${uid} chars ${answer.text.length} redactions ${redactions} ${Math.round(latency)} ms`);
  return {
    status: 200,
    body: { ok: true, assist_id: assistId, text: answer.text, text_shape: target.shape, markup: target.markup, translated: answer.translated, redactions, model },
  };
}

async function doCrosscheck(p: Extract<Parsed, { action: 'crosscheck' }>, uid: string, cfg: AssistConfig, deps: Deps): Promise<Reply> {
  const { gw } = deps;
  const b = await gw.begin({ caseId: p.caseId, action: 'crosscheck', fieldKey: null, judgementId: null });
  if (b.error) return mapBeginError(b.error, deps.now);
  const begun = readBegin(b.data, false);
  if (isReply(begun)) return begun;
  const { assistId } = begun;
  // false when name_match is over a limit or the monthly budget is used up: the rules still run, the name check does
  // not. SEC-AS-6: only an explicit `true` from report_assist_begin allows the model call (fail closed).
  const namesAllowed = isRecord(b.data) && b.data.names_allowed === true;
  const adapter = createAdapter(cfg.names, deps.fetch);

  const t = await loadTemplate(gw, p.caseId);
  const cc = isReply(t) ? t : await loadCheckContext(gw, p.caseId);
  if (isReply(t) || isReply(cc)) {
    const r = (isReply(t) ? t : cc) as Reply;
    await finishOrLog(gw, assistId, { ok: false, error_code: 'internal', ...usageResult(adapter.provider, adapter.model, [], 0), redactions: 0 });
    return r;
  }
  const groups = buildCheckInputs(t.template, cc.extraction, cc.suggestions);
  const all = crosscheck({ groups, acknowledged: cc.acknowledged }).unsettled; // every unsettled name pair
  const cachedUsed = all.filter((x) => cc.cached.has(x.hash)).length;
  const verdicts: Record<string, NameVerdict> = Object.fromEntries(cc.cached);
  const first = crosscheck({ groups, verdicts, acknowledged: cc.acknowledged });

  let asked = 0;
  let namesFailed = false;
  const usages: Usage[] = [];
  let latency = 0;
  let model = adapter.model;
  let redactions = 0;
  const fresh: { pair_hash: string; verdict: string; reason: string }[] = [];
  const prepared = first.unsettled.length && namesAllowed && !cfg.names.disabled
    ? prepareNames(first.unsettled.slice(0, MAX_NAME_PAIRS_PER_CALL), cfg.textTimeoutMs, cfg.caps.name_match)
    : null;
  if (prepared) {
    redactions = prepared.redactions;
    asked = prepared.byId.size;
    const r = await adapter.complete(prepared.request);
    usages.push(r.usage);
    latency = r.latencyMs;
    if (r.ok) {
      model = r.model;
      const got = readNameAnswer(r.text, prepared.byId);
      if (got) {
        for (const [hash, v] of got) {
          verdicts[hash] = v;
          // stub verdicts are never cached: they would stay "unsure" after a real provider is configured
          if (adapter.provider !== 'stub') fresh.push({ pair_hash: hash, verdict: v.verdict, reason: v.reason });
        }
      } else namesFailed = true;
    } else {
      namesFailed = true;
      gw.log(`name check provider ${adapter.provider} failed: ${r.code}${r.status ? ' ' + r.status : ''} assist ${assistId}`);
    }
  }
  const final: Finding[] = fresh.length || asked ? crosscheck({ groups, verdicts, acknowledged: cc.acknowledged }).findings : first.findings;
  await finishOrLog(gw, assistId, {
    ok: !namesFailed,
    ...(namesFailed ? { error_code: 'upstream_error' } : {}),
    ...usageResult(adapter.provider, model, usages, latency),
    redactions,
    name_verdicts: fresh,
  });
  gw.log(`crosscheck ok assist ${assistId} user ${uid} findings ${final.length} asked ${asked} cached ${cachedUsed}${namesFailed ? ' names_failed' : ''}`);
  return {
    status: 200,
    body: {
      ok: true,
      findings: final,
      checked_at: (deps.now ?? (() => new Date()))().toISOString(),
      names: { asked, cached: cachedUsed, ...(namesFailed ? { failed: true } : {}) },
    },
  };
}

async function doDraft(p: Extract<Parsed, { action: 'draft' }>, uid: string, cfg: AssistConfig, deps: Deps): Promise<Reply> {
  const { gw } = deps;
  if (cfg.draft.disabled) return fail('assist_disabled');
  const b = await gw.begin({ caseId: p.caseId, action: 'draft', fieldKey: null, judgementId: p.judgementId });
  if (b.error) return mapBeginError(b.error, deps.now);
  const begun = readBegin(b.data, true);
  if (isReply(begun)) return begun;
  const assistId = begun.assistId;
  const draftId = begun.draftId!;
  const adapter = createAdapter(cfg.draft, deps.fetch);

  let finishedOnce = false;
  const finishDraft = async (result: Record<string, unknown>) => {
    if (finishedOnce) return false;
    finishedOnce = true;
    return finishOrLog(gw, assistId, result);
  };
  const failEarly = async (code: string, reply: Reply, extra: Record<string, unknown> = {}) => {
    await finishDraft({
      ok: false, error_code: code, ...usageResult(adapter.provider, adapter.model, [], 0), redactions: 0,
      draft: { status: 'failed', error_code: code, ...extra },
    });
    return reply;
  };

  // Context, under the caller's JWT, before answering (the JWT is not used after the reply).
  const t = await loadTemplate(gw, p.caseId);
  if (isReply(t)) return failEarly('upstream_error', t);
  const tpl = t.template;
  if (!tpl.judgement || !tpl.draftPrompt) return failEarly('upstream_error', fail('draft_unavailable'));
  const jr = await gw.judgement(p.judgementId);
  if (jr.error) return failEarly('upstream_error', fail('internal'));
  if (!jr.data || jr.data.case_id !== p.caseId) return failEarly('upstream_error', fail('judgement_changed'));
  const outcome = tpl.judgement.outcomes.find((o) => o.key === jr.data!.outcome_key);
  if (!outcome) return failEarly('upstream_error', fail('judgement_changed'));

  const [cc, ev, comments, matches, checklist, tasks] = await Promise.all([
    loadCheckContext(gw, p.caseId),
    must(gw, 'evidence', gw.evidence(p.caseId)),
    must(gw, 'comments', gw.comments(p.caseId)),
    must(gw, 'matches', gw.matches(p.caseId)),
    must(gw, 'checklist', gw.checklist(p.caseId)),
    must(gw, 'tasks', gw.tasks(p.caseId)),
  ]);
  for (const x of [cc, ev, comments, matches, checklist, tasks]) if (isReply(x)) return failEarly('upstream_error', x);
  const evidence = (ev as EvidenceRow[]).filter((e) => e.case_id === p.caseId);
  const ids = evidence.map((e) => e.id);
  const [labels, ocr] = ids.length
    ? await Promise.all([must(gw, 'labels', gw.labels(ids)), must(gw, 'ocr', gw.ocr(ids))])
    : [[] as LabelRow[], [] as OcrRow[]];
  for (const x of [labels, ocr]) if (isReply(x)) return failEarly('upstream_error', x);
  const check = cc as CheckContext;
  const taskRows = tasks as TaskRow[];
  const files = buildFiles(p.caseId, evidence, labels as LabelRow[], comments as CommentRow[], ocr as OcrRow[], matches as MatchRow[], t.categories, t.fieldKeyById, taskRows);
  const groups = buildCheckInputs(tpl, check.extraction, check.suggestions);
  const findings = crosscheck({ groups, verdicts: Object.fromEntries(check.cached), acknowledged: check.acknowledged }).findings;
  const checklistItems: ChecklistItem[] = (checklist as ChecklistRow[])
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.description.localeCompare(b.description))
    .map((c) => ({ description: c.description, mandatory: c.is_mandatory, status: c.status, files: c.evidence_count ?? 0 }));
  const openTasks = taskRows.filter((x) => x.status === 'pending' || x.status === 'in_progress').map((x) => x.title).sort();

  const taskIntentions = buildTaskIntentions(taskRows, files);
  const built = buildBundle({ template: tpl, files, extraction: check.extraction, checklist: checklistItems, findings, openTasks, taskIntentions, judgement: { id: jr.data.id, outcome, notes: jr.data.notes } }, cfg.caps.draft);
  if (!built.ok) {
    gw.log(`draft bundle too large: ${built.chars} chars assist ${assistId}`);
    return failEarly('too_large', fail('too_large'));
  }
  const bundle = built.bundle;
  const prepared = prepareDraft(tpl, bundle, outcome, jr.data.notes, cfg.draft, cfg.jsonMode.draft);
  const vin = { template: tpl, outcome, handles: bundle.handles, identifiers: identifierCandidates(tpl, check.extraction, check.suggestions), context: bundle.context };

  const background = async () => {
    try {
      const mr = await gw.markRunning(draftId);
      if (mr.error) {
        gw.log(`draft mark running failed: ${mr.error.code ?? 'unknown'} draft ${draftId}`);
        await finishDraft({ ok: false, error_code: 'upstream_error', ...usageResult(adapter.provider, adapter.model, [], 0), redactions: bundle.context.redactions, draft: { status: 'failed', error_code: 'upstream_error', bundle_sha256: bundle.sha256, context: bundle.context } });
        return;
      }
      const run = await runDraft(adapter, prepared, vin);
      const usage = usageResult(adapter.provider, run.model, run.usages, run.latencyMs);
      if (run.ok) {
        const outputJson = JSON.stringify(run.output);
        await finishDraft({
          ok: true, ...usage, redactions: run.output.context.redactions, output_sha256: sha256Hex(outputJson), evidence_refs: run.evidenceIds,
          draft: { status: 'done', output: run.output, output_hashes: run.hashes, bundle_sha256: bundle.sha256, context: run.output.context },
        });
        gw.log(`draft done draft ${draftId} fields ${run.output.fields.length} photos ${run.output.photos.length} dropped ${run.output.dropped.length} attempts ${run.attempts} ${run.latencyMs} ms`);
      } else {
        await finishDraft({
          ok: false, error_code: run.errorCode, ...usage, redactions: bundle.context.redactions,
          draft: { status: 'failed', error_code: run.errorCode, bundle_sha256: bundle.sha256, context: bundle.context },
        });
        gw.log(`draft failed draft ${draftId}: ${run.errorCode} attempts ${run.attempts} ${run.latencyMs} ms`);
      }
    } catch (e) {
      gw.log(`draft background threw: ${(e as Error).name} draft ${draftId}`);
      await finishDraft({ ok: false, error_code: 'upstream_error', ...usageResult(adapter.provider, adapter.model, [], 0), redactions: 0, draft: { status: 'failed', error_code: 'upstream_error' } });
    }
  };
  deps.defer(background());
  gw.log(`draft queued draft ${draftId} user ${uid} files ${bundle.context.files} chars ${bundle.text.length}${bundle.context.truncated ? ' truncated' : ''}`);
  return { status: 202, body: { ok: true, draft_id: draftId, status: 'queued', context: bundle.context } };
}

// ------------------------------------------------------------------------------------------------

export async function handleReportAssist(req: AssistRequest, cfg: AssistConfig, deps: Deps): Promise<Reply> {
  const cors = corsHeaders(req.origin, cfg.allowedOrigins);
  const withCors = (r: Reply): Reply => ({ ...r, headers: { ...(cors ?? {}), ...(r.headers ?? {}) } });
  if (cors === null) return fail('forbidden');
  if (req.method === 'OPTIONS') return { status: 204, body: {}, headers: cors };
  if (req.method !== 'POST') return withCors(fail('method_not_allowed'));
  if (!req.hasAuth) return withCors(fail('unauthorized'));
  const body = typeof req.body === 'string' ? req.body : await req.body();
  if (body === null || utf8Length(body) > MAX_BODY_BYTES) return withCors(fail('too_large'));
  const parsed = parseBody(body, cfg.caps);
  if (isReply(parsed)) return withCors(parsed);
  const uid = await deps.gw.verifyCaller();
  if (!uid) return withCors(fail('unauthorized'));
  switch (parsed.action) {
    case 'format': return withCors(await doFormat(parsed, uid, cfg, deps));
    case 'crosscheck': return withCors(await doCrosscheck(parsed, uid, cfg, deps));
    case 'draft': return withCors(await doDraft(parsed, uid, cfg, deps));
  }
}
