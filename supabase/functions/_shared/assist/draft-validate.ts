// Server validation of a draft answer (docs/17 §C3), before anything is stored. Pure.
//   keys (unknown / draft:false / duplicate → dropped), types (ported normaliseValue), shapes and markup, handles and
//   control characters out of prose, identifiers only when present in the case data, the judgement's fixed values
//   (`sets`: a different value fails the draft, a missing one is filled), ID numbers removed again, refs mapped to
//   this case's usable files only, the photo plan checked and renumbered, fill / change / same per field, hashes.
import { normaliseValue as normaliseCheck, sha256Hex } from '../crosscheck/index.ts';
import type { Handle } from './bundle.ts';
import { allFields, type FieldModel, ID_CHECK_KINDS, type Outcome, type TemplateModel } from './context.ts';
import { createRedactor } from './redact.ts';
import { reshapeText, stripHandles, stripMarkup } from './shapes.ts';
import { clip, hashForm, isRecord, stripControls, tidyLines } from './text.ts';
import { comparableValue, MAX_LONG_TEXT, MAX_TEXT, normaliseFieldValue } from './values.ts';

export const MAX_PHOTOS_PER_SECTION = 60;
export const MAX_PHOTOS = 500;
export const MAX_CAPTION = 300;
export const MAX_NOTE = 300;
export const MAX_GAPS = 50;
export const MAX_GAP = 300;

export interface DraftRef {
  handle: string;
  evidence_id: string;
  label: string;
}
export interface DraftField {
  key: string;
  value: string;
  kind: 'fill' | 'change' | 'same';
  refs: DraftRef[];
  supported: boolean;
  note?: string;
}
export interface DraftPhoto {
  handle: string;
  evidence_id: string;
  section_key: string;
  position: number;
  caption: string;
}
export interface DraftOutput {
  fields: DraftField[];
  photos: DraftPhoto[];
  gaps: string[];
  dropped: { key: string; reason: string }[];
  context: { files: number; truncated: boolean; redactions: number };
}

export interface ValidateInput {
  template: TemplateModel;
  outcome: Outcome;
  handles: Map<string, Handle>;
  /** Identifier candidates per field key (current value, intake extraction, OCR suggestions). */
  identifiers: Map<string, string[]>;
  context: { files: number; truncated: boolean; redactions: number };
}

export type ValidateResult =
  | { ok: true; output: DraftOutput; hashes: Record<string, string>; evidenceIds: string[]; redactions: number }
  | { ok: false; code: 'invalid_output' | 'contradicts_judgement'; errors: string[] };

/** The JSON object in a model answer (code fences and text around it tolerated); null when there is none. */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const s = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const tryParse = (t: string): unknown => {
    try {
      return JSON.parse(t);
    } catch {
      return undefined;
    }
  };
  let v = tryParse(s);
  if (v === undefined) {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) v = tryParse(s.slice(a, b + 1));
  }
  return isRecord(v) ? v : null;
}

const HANDLE = /^E([1-9]\d{0,4})$/;
/** A template field key; anything else the model put in `key` is not stored (SEC-AS-2). */
const KEY = /^[a-z][a-z0-9_]{0,79}$/;
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Text value cleaned for its field (prose rules); '' when nothing is left. */
function cleanText(f: FieldModel, raw: string): string {
  if (f.type === 'long_text') return reshapeText(raw, f.shape ?? 'paragraphs', f.markup, { handles: true });
  // one-line text: no markup, no handles, no line breaks
  return tidyLines(stripMarkup(stripHandles(stripControls(raw))).replace(/\s*\n\s*/g, ' ')).trim();
}

const fileLabel = (h: Handle) => (h.file.categories[0]?.name ?? h.file.type);

export function validateDraft(raw: string, input: ValidateInput): ValidateResult {
  const j = parseJsonObject(raw);
  if (!j) return { ok: false, code: 'invalid_output', errors: ['The answer is not a JSON object.'] };
  if (!Array.isArray(j.fields)) return { ok: false, code: 'invalid_output', errors: ['"fields" must be an array.'] };
  if (j.photos !== undefined && !Array.isArray(j.photos)) return { ok: false, code: 'invalid_output', errors: ['"photos" must be an array.'] };
  if (j.gaps !== undefined && !Array.isArray(j.gaps)) return { ok: false, code: 'invalid_output', errors: ['"gaps" must be an array.'] };

  const red = createRedactor();
  const fields = new Map(allFields(input.template).map((f) => [f.key, f]));
  const dropped: { key: string; reason: string }[] = [];
  const seen = new Set<string>();
  const kept = new Map<string, { value: string; refs: DraftRef[]; note?: string }>();
  const contradictions: string[] = [];
  const sets = input.outcome.sets;

  for (const item of j.fields as unknown[]) {
    if (!isRecord(item) || typeof item.key !== 'string') {
      dropped.push({ key: '', reason: 'not a {key, value} entry' });
      continue;
    }
    // SEC-AS-2: the key is echoed into the stored output (`dropped`) only when it has the shape of a field key, so
    // the model cannot smuggle free text (or an ID number) past validation through it.
    const key = KEY.test(item.key) ? item.key : '';
    const f = key ? fields.get(key) : undefined;
    if (!f) { dropped.push({ key, reason: 'unknown field' }); continue; }
    if (!f.draft) { dropped.push({ key, reason: 'field is not drafted' }); continue; }
    if (seen.has(key)) { dropped.push({ key, reason: 'duplicate' }); continue; }
    seen.add(key);

    // value: prose cleaned first, then the type rules
    let rawValue: unknown = item.value;
    if (typeof rawValue === 'string' && (f.type === 'long_text' || f.type === 'text')) rawValue = red(cleanText(f, rawValue));
    const limit = f.type === 'text' ? MAX_TEXT : MAX_LONG_TEXT;
    const norm = typeof rawValue === 'string' && (f.type === 'long_text' || f.type === 'text') && rawValue.length > limit
      ? { value: null, error: `longer than ${limit} characters` }
      : normaliseFieldValue(f.type, rawValue, f.options);

    if (own(sets, key)) {
      const fixed = sets[key];
      const want = comparableValue(f.type, fixed);
      const got = norm.error ? String(rawValue ?? '').trim() : comparableValue(f.type, norm.value);
      if (got !== '' && got !== want) {
        contradictions.push(`${key} must be ${fixed === null || fixed === '' ? 'empty' : JSON.stringify(fixed)} (the recorded judgement), not ${JSON.stringify(clip(got, 80))}.`);
      }
      continue; // fixed fields are written from the judgement below
    }
    if (norm.error) { dropped.push({ key, reason: norm.error }); continue; }
    if (norm.value === null) continue; // left empty: no suggestion (the model never clears a value)
    // SEC-AS-2: a number / currency value is digits only, so redaction cannot rewrite it: drop one that reads as an ID.
    if ((f.type === 'number' || f.type === 'currency') && red(norm.value) !== norm.value) { dropped.push({ key, reason: 'reads as an ID number' }); continue; }

    if (f.checkKind && ID_CHECK_KINDS.has(f.checkKind)) {
      const mine = normaliseCheck(f.checkKind, norm.value);
      const known = (input.identifiers.get(key) ?? []).map((v) => normaliseCheck(f.checkKind!, v)).filter(Boolean);
      if (!mine || !known.includes(mine)) { dropped.push({ key, reason: 'identifier not found in the case data' }); continue; }
    }

    const refs: DraftRef[] = [];
    if (Array.isArray(item.refs)) {
      for (const r of item.refs) {
        if (typeof r !== 'string') continue;
        const h = HANDLE.test(r.trim()) ? input.handles.get(r.trim()) : undefined;
        if (h && !refs.some((x) => x.handle === h.handle)) refs.push({ handle: h.handle, evidence_id: h.file.id, label: fileLabel(h) });
      }
    }
    const note = typeof item.note === 'string' && item.note.trim() ? clip(red(cleanTextLine(item.note)), MAX_NOTE) : undefined;
    kept.set(key, { value: norm.value, refs, ...(note ? { note } : {}) });
  }

  if (contradictions.length) return { ok: false, code: 'contradicts_judgement', errors: contradictions };

  // The judgement's fixed values (also when the model left them out).
  for (const [key, fixed] of Object.entries(sets)) {
    const f = fields.get(key);
    if (!f || !f.draft) continue;
    const norm = normaliseFieldValue(f.type, fixed ?? '', f.options);
    kept.set(key, { value: norm.error ? (fixed ?? '') : (norm.value ?? ''), refs: [] });
  }

  // Classify, in template order.
  const out: DraftField[] = [];
  const hashes: Record<string, string> = {};
  for (const f of allFields(input.template)) {
    const k = kept.get(f.key);
    if (!k) continue;
    const current = comparableValue(f.type, f.value);
    const mine = comparableValue(f.type, k.value);
    const kind = current === '' ? (mine === '' ? 'same' : 'fill') : mine === current ? 'same' : 'change';
    const fixed = own(sets, f.key);
    out.push({
      key: f.key,
      value: k.value,
      kind,
      refs: k.refs,
      supported: fixed || f.type !== 'long_text' || k.refs.length > 0,
      ...(k.note ? { note: k.note } : {}),
    });
    hashes[f.key] = sha256Hex(hashForm(k.value));
  }

  // Photo plan.
  const photoSections = new Map(input.template.sections.filter((s) => s.categories.length > 0).map((s) => [s.key, s]));
  const used = new Set<string>();
  const perSection = new Map<string, { h: Handle; pos: number; order: number; caption: string }[]>();
  let order = 0;
  let total = 0;
  for (const p of (Array.isArray(j.photos) ? j.photos : []) as unknown[]) {
    if (!isRecord(p) || typeof p.ref !== 'string' || typeof p.section_key !== 'string') continue;
    const h = input.handles.get(p.ref.trim());
    if (!h || h.file.type !== 'photo' || used.has(h.file.id)) continue;
    if (!photoSections.has(p.section_key)) continue;
    const list = perSection.get(p.section_key) ?? [];
    if (list.length >= MAX_PHOTOS_PER_SECTION || total >= MAX_PHOTOS) continue;
    used.add(h.file.id);
    total++;
    const caption = typeof p.caption === 'string' ? clip(red(cleanTextLine(p.caption)), MAX_CAPTION) : '';
    const pos = typeof p.position === 'number' && Number.isFinite(p.position) ? p.position : Number.MAX_SAFE_INTEGER;
    list.push({ h, pos, order: order++, caption });
    perSection.set(p.section_key, list);
  }
  const photos: DraftPhoto[] = [];
  for (const s of input.template.sections) {
    const list = perSection.get(s.key);
    if (!list) continue;
    list.sort((a, b) => a.pos - b.pos || a.order - b.order);
    list.forEach((x, i) => photos.push({ handle: x.h.handle, evidence_id: x.h.file.id, section_key: s.key, position: i + 1, caption: x.caption }));
  }

  const gaps = ((Array.isArray(j.gaps) ? j.gaps : []) as unknown[])
    .filter((g): g is string => typeof g === 'string' && g.trim() !== '')
    .slice(0, MAX_GAPS)
    .map((g) => clip(red(cleanTextLine(g)), MAX_GAP));

  const evidenceIds = [...new Set([...out.flatMap((f) => f.refs.map((r) => r.evidence_id)), ...photos.map((p) => p.evidence_id)])].sort();
  return {
    ok: true,
    output: { fields: out, photos, gaps, dropped, context: { ...input.context, redactions: input.context.redactions + red.count } },
    hashes,
    evidenceIds,
    redactions: red.count,
  };
}

function cleanTextLine(s: string): string {
  return tidyLines(stripMarkup(stripHandles(stripControls(s))).replace(/\s*\n\s*/g, ' ')).trim();
}
