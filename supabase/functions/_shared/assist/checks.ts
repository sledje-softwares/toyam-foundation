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

/**
 * OCR values per check group at most (SEC-AS-8). The rules compare every pair of a group's values (O(n²), each
 * unsettled name pair hashed), and suggestions come from files anyone on the case can upload (up to 2 000 rows), so
 * a group is capped; the same text read from several files counts once.
 */
export const MAX_OCR_VALUES_PER_GROUP = 24;

/** Suggestions that still count (pending or accepted), by field id; one per distinct value (first file kept). */
function liveSuggestions(rows: SuggestionRow[]): Map<string, SuggestionRow[]> {
  const m = new Map<string, SuggestionRow[]>();
  for (const s of rows) {
    if (s.status === 'rejected' || typeof s.value !== 'string' || !s.value.trim()) continue;
    const list = m.get(s.field_id) ?? [];
    list.push(s);
    m.set(s.field_id, list);
  }
  for (const [k, list] of m) {
    list.sort((a, b) => (a.evidence_id + a.value).localeCompare(b.evidence_id + b.value));
    const seen = new Set<string>();
    m.set(k, list.filter((x) => {
      const v = x.value.trim();
      if (seen.has(v)) return false;
      seen.add(v);
      return true;
    }));
  }
  return m;
}

export function buildCheckInputs(t: TemplateModel, extraction: Record<string, string>, suggestions: SuggestionRow[]): CheckGroupInput[] {
  const sug = liveSuggestions(suggestions);
  const out: CheckGroupInput[] = [];
  for (const [group, fields] of [...checkGroups(t).entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const values: CheckValue[] = [];
    let ocrCount = 0;
    for (const f of fields) {
      if (f.value && f.value.trim()) values.push({ source: 'report', field_key: f.key, value: f.value });
      const x = extraction[f.key];
      if (typeof x === 'string' && x.trim()) values.push({ source: 'intake', field_key: f.key, value: x });
      for (const s of sug.get(f.id) ?? []) {
        if (ocrCount >= MAX_OCR_VALUES_PER_GROUP) break;
        ocrCount++;
        values.push({ source: 'ocr', field_key: f.key, value: s.value, evidence_id: s.evidence_id });
      }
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
