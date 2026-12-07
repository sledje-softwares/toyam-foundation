// Mail analysis (D77): strict parser of the model's answer, tolerant of junk around the JSON. Never throws; never
// trusts a file number, category code, field key or checklist key it was not given. Labels go through the
// per-file labeller's parser (same codes and limits); suggestions are cleaned, ID numbers removed (D66), deduplicated.
import { extractJson, parseLabelAnswer, safeSlice } from '../../../labeller/src/prompt.ts';
import type { LabelAnswer } from '../../../labeller/src/prompt.ts';
import { redactIds } from '../../../../supabase/functions/_shared/assist/redact.ts';
import { MAX_ACTION, MAX_REASON, MAX_SUGGESTIONS } from './prompt.ts';

export interface ParsedSuggestion {
  action: string;
  reason: string;
  category_code: string | null;
  duplicate_of_item_id: string | null;
}

export interface MailAnswer {
  ok: boolean;                                        // a JSON object was found
  labels: Array<{ evidence_id: string; answer: LabelAnswer }>;
  suggestions: ParsedSuggestion[];
  problems: string[];                                 // short, no answer text (for logs)
}

export interface ParseContext {
  /** file number -> evidence id, for the files this call asked to label */
  labelFiles: Map<number, string>;
  codes: Set<string>;
  fieldKeys: Set<string>;
  /** C1.. -> checklist item id */
  checklist: Map<string, string>;
  /** keys of the standard items: a suggestion marked as one of them is dropped (the checklist has it already) */
  standard?: Set<string>;
}

/** Collapse spaces, drop control characters; cut at a word boundary to `max`. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  let t = v.toWellFormed().replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > max) {
    const cut = safeSlice(t, max);
    const sp = cut.lastIndexOf(' ');
    t = (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/, '');
  }
  return t;
}

export function actionKey(action: string): string {
  return action.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function parseMailAnswer(text: string, pc: ParseContext): MailAnswer {
  const out: MailAnswer = { ok: false, labels: [], suggestions: [], problems: [] };
  const json = extractJson(text);
  if (json === null) return { ...out, problems: ['no JSON object in the answer'] };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...out, problems: ['answer is not valid JSON'] };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...out, problems: ['answer is not an object'] };
  const obj = raw as Record<string, unknown>;
  out.ok = true;

  const seenFiles = new Set<number>();
  for (const item of Array.isArray(obj.files) ? obj.files : []) {
    if (typeof item !== 'object' || item === null) continue;
    const n = Number((item as Record<string, unknown>).n);
    const ev = pc.labelFiles.get(n);
    if (!Number.isInteger(n) || ev === undefined) {
      out.problems.push(`label for a file not asked for (${String((item as Record<string, unknown>).n).slice(0, 10)})`);
      continue;
    }
    if (seenFiles.has(n)) continue;
    seenFiles.add(n);
    const answer = parseLabelAnswer(JSON.stringify(item), pc.codes, pc.fieldKeys);
    if (answer.error) out.problems.push(`file ${n}: ${answer.error.slice(0, 120)}`);
    if (answer.ok) out.labels.push({ evidence_id: ev, answer });
  }
  for (const n of pc.labelFiles.keys()) if (!seenFiles.has(n)) out.problems.push(`no label for file ${n}`);

  const seen = new Set<string>();
  for (const item of Array.isArray(obj.suggestions) ? obj.suggestions : []) {
    if (out.suggestions.length >= MAX_SUGGESTIONS) break;
    if (typeof item !== 'object' || item === null) continue;
    const s = item as Record<string, unknown>;
    const dup = typeof s.duplicate_of === 'string' ? s.duplicate_of.trim().toUpperCase() : '';
    if (pc.standard?.has(dup)) {
      out.problems.push('suggestion repeats a standard checklist item');
      continue;
    }
    const action = cleanText(redactIds(typeof s.action === 'string' ? s.action : '').text, MAX_ACTION);
    const reason = cleanText(redactIds(typeof s.reason === 'string' ? s.reason : '').text, MAX_REASON);
    if (action.length < 3) continue;
    const key = actionKey(action);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const cat = typeof s.category === 'string' ? s.category.trim() : '';
    if (cat && cat.toLowerCase() !== 'null' && !pc.codes.has(cat)) out.problems.push('unknown suggestion category');
    out.suggestions.push({
      action,
      reason: reason.length >= 3 ? reason : 'From the insurer\'s email.',
      category_code: pc.codes.has(cat) ? cat : null,
      duplicate_of_item_id: pc.checklist.get(dup) ?? null,
    });
  }
  return out;
}
