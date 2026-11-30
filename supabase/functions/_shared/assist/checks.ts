// Cross-check inputs from the template's `check` attributes (docs/17 §D, D63): report values, the insurer mail
// extraction and OCR suggestions per check group; identifier candidates for the draft validator. Pure.
import type { CheckGroupInput, CheckValue } from '../crosscheck/index.ts';
import { allFields, type FieldModel, type SuggestionRow, type TemplateModel } from './context.ts';

/** Fields joined by `check.group` (a field without a group is its own group, named by its key). */
export function checkGroups(t: TemplateModel): Map<string, FieldModel[]> {
  const g = new Map<string, FieldModel[]>();
  for (const f of allFields(t)) {
    if (!f.checkKind) continue;
    const name = f.checkGroup ?? f.key;
    const list = g.get(name) ?? [];
    list.push(f);
    g.set(name, list);
  }
  return g;
}

/** Suggestions that still count (pending or accepted), by field id. */
function liveSuggestions(rows: SuggestionRow[]): Map<string, SuggestionRow[]> {
  const m = new Map<string, SuggestionRow[]>();
  for (const s of rows) {
    if (s.status === 'rejected' || typeof s.value !== 'string' || !s.value.trim()) continue;
    const list = m.get(s.field_id) ?? [];
    list.push(s);
    m.set(s.field_id, list);
  }
  for (const list of m.values()) list.sort((a, b) => (a.evidence_id + a.value).localeCompare(b.evidence_id + b.value));
  return m;
}

export function buildCheckInputs(t: TemplateModel, extraction: Record<string, string>, suggestions: SuggestionRow[]): CheckGroupInput[] {
  const sug = liveSuggestions(suggestions);
  const out: CheckGroupInput[] = [];
  for (const [group, fields] of [...checkGroups(t).entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const values: CheckValue[] = [];
    for (const f of fields) {
      if (f.value && f.value.trim()) values.push({ source: 'report', field_key: f.key, value: f.value });
      const x = extraction[f.key];
      if (typeof x === 'string' && x.trim()) values.push({ source: 'intake', field_key: f.key, value: x });
      for (const s of sug.get(f.id) ?? []) values.push({ source: 'ocr', field_key: f.key, value: s.value, evidence_id: s.evidence_id });
    }
    out.push({ group, kind: fields[0].checkKind!, field_keys: fields.map((f) => f.key), values });
  }
  return out;
}

/** Identifier candidates per field key: every value of the field's check group from report, mail and OCR. */
export function identifierCandidates(t: TemplateModel, extraction: Record<string, string>, suggestions: SuggestionRow[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const g of buildCheckInputs(t, extraction, suggestions)) {
    const vals = [...new Set(g.values.map((v) => v.value))];
    for (const k of g.field_keys) m.set(k, vals);
  }
  return m;
}

/** `intake_extractions.extracted` read defensively: string values only. */
export function readExtraction(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x === 'string' && x.trim()) out[k] = x;
    else if (typeof x === 'number' && Number.isFinite(x)) out[k] = String(x);
  }
  return out;
}
