// Whole-report draft run (docs/17 §C, D68): request from the bundle, provider call, validation, one retry with the
// errors listed when the answer is unparsable or contradicts the judgement, then a result for report_assist_finish.
// Pure apart from the injected adapter.
import type { Bundle } from './bundle.ts';
import type { AssistConfig } from './config.ts';
import type { Outcome, TemplateModel } from './context.ts';
import { type DraftOutput, validateDraft, type ValidateInput } from './draft-validate.ts';
import { draftSchema, draftSystem, retryNote } from './prompts.ts';
import type { TextAdapter, TextRequest, Usage } from './provider.ts';
import { clip } from './text.ts';

export type DraftErrorCode = 'upstream_error' | 'upstream_timeout' | 'invalid_output' | 'contradicts_judgement';

export interface PreparedDraft {
  request: TextRequest;
  system: string;
}

/** Test-only markers in the judgement notes, honoured by the stub provider alone (sectest probes). */
export const STUB_CONTRADICT = '[stub:contradict]';
export const STUB_INVALID = '[stub:invalid]';

/** Deterministic stub draft: the judgement's fixed values, placeholders for empty long texts, photos by category. */
export function stubDraft(t: TemplateModel, bundle: Bundle, outcome: Outcome, notes: string): string {
  if (notes.includes(STUB_INVALID)) return 'This is not JSON.';
  const first = bundle.handles.values().next().value?.handle;
  const fields: { key: string; value: string; refs: string[]; note?: string }[] = [];
  let contradicted = false;
  for (const s of t.sections) {
    for (const f of s.fields) {
      if (!f.draft) continue;
      if (Object.prototype.hasOwnProperty.call(outcome.sets, f.key)) {
        let v = outcome.sets[f.key] ?? '';
        if (notes.includes(STUB_CONTRADICT) && !contradicted) {
          contradicted = true;
          v = f.options.find((o) => o !== v) ?? `${v} (changed)`;
        }
        fields.push({ key: f.key, value: v, refs: [] });
      } else if (f.type === 'long_text' && !(f.value ?? '').trim()) {
        fields.push({ key: f.key, value: `[to be confirmed: ${f.label}]`, refs: first ? [first] : [], note: 'Stub draft: no model was called.' });
      }
    }
  }
  const photos: { ref: string; section_key: string; position: number; caption: string }[] = [];
  const used = new Set<string>();
  for (const s of t.sections) {
    if (!s.categories.length) continue;
    const codes = new Set(s.categories.map((c) => c.code));
    let pos = 0;
    for (const h of bundle.handles.values()) {
      if (pos >= 5) break;
      if (h.file.type !== 'photo' || used.has(h.handle) || !h.file.categories.some((c) => codes.has(c.code))) continue;
      used.add(h.handle);
      photos.push({ ref: h.handle, section_key: s.key, position: ++pos, caption: h.file.categories[0]?.name ?? 'Photo' });
    }
  }
  return JSON.stringify({ fields, photos, gaps: ['Stub draft: no model was called.'] });
}

export function prepareDraft(t: TemplateModel, bundle: Bundle, outcome: Outcome, notes: string, cfg: AssistConfig['draft'], jsonMode: AssistConfig['jsonMode']['draft']): PreparedDraft {
  const system = draftSystem(t);
  return {
    system,
    request: {
      feature: 'draft',
      system,
      turns: [{ role: 'user', text: bundle.text }],
      json: { name: 'report_draft', schema: draftSchema(t) },
      maxTokens: cfg.maxOutput,
      effort: cfg.kind === 'anthropic' ? cfg.effort : null,
      thinking: cfg.kind === 'anthropic',
      thinkingBudget: cfg.kind === 'openai_compatible' ? cfg.thinkingBudget : null,
      jsonMode,
      timeoutMs: cfg.timeoutMs,
      stub: () => stubDraft(t, bundle, outcome, notes),
    },
  };
}

export type DraftRun =
  | { ok: true; output: DraftOutput; hashes: Record<string, string>; evidenceIds: string[]; usages: Usage[]; model: string; latencyMs: number; redactions: number; attempts: number }
  | { ok: false; errorCode: DraftErrorCode; usages: Usage[]; model: string; latencyMs: number; attempts: number };

/** A retry needs at least this much (or a quarter of DRAFT_TIMEOUT_MS, if less) left (SEC-AS-7). */
export const MIN_RETRY_MS = 20_000;

/**
 * Both attempts together stay within the request's `timeoutMs` (DRAFT_TIMEOUT_MS): the retry gets what the first
 * attempt left, and is skipped when that is under MIN_RETRY_MS. Two full-length attempts would outlive the platform's
 * wall-clock limit (150 s on the free plan), the isolate would be stopped before `report_assist_finish`, and the paid
 * call would never reach the usage row or the budget (SEC-AS-7).
 */
export async function runDraft(adapter: TextAdapter, prepared: PreparedDraft, vin: ValidateInput): Promise<DraftRun> {
  const usages: Usage[] = [];
  let latencyMs = 0;
  let model = adapter.model;
  let req = prepared.request;
  const budgetMs = prepared.request.timeoutMs;
  const minRetryMs = Math.min(MIN_RETRY_MS, Math.floor(budgetMs / 4));
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await adapter.complete(req);
    usages.push(r.usage);
    latencyMs += r.latencyMs;
    if (!r.ok) {
      const errorCode: DraftErrorCode = r.code === 'timeout' ? 'upstream_timeout' : r.code === 'truncated' ? 'invalid_output' : 'upstream_error';
      return { ok: false, errorCode, usages, model, latencyMs, attempts: attempt };
    }
    model = r.model;
    const v = validateDraft(r.text, vin);
    if (v.ok) return { ok: true, output: v.output, hashes: v.hashes, evidenceIds: v.evidenceIds, usages, model, latencyMs, redactions: v.redactions, attempts: attempt };
    const left = budgetMs - latencyMs;
    if (attempt === 2 || left < minRetryMs) return { ok: false, errorCode: v.code, usages, model, latencyMs, attempts: attempt };
    req = {
      ...prepared.request,
      timeoutMs: left,
      turns: [...prepared.request.turns, { role: 'assistant', text: clip(r.text, 60_000) }, { role: 'user', text: retryNote(v.errors) }],
    };
  }
  return { ok: false, errorCode: 'upstream_error', usages, model, latencyMs, attempts: 2 };
}
