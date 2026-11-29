// config/templates/*.yaml → JSON for public.load_case_template(), and → IntakeTemplate for tests.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { parse } from 'yaml';
import type { IntakeConfig, IntakeTemplate } from '../../../supabase/functions/_shared/intake/types.ts';
import { imageSize, sniffImage, toBase64 } from '../../../supabase/functions/_shared/report/image.ts';
import { templateInfo, validateLayout } from '../../../supabase/functions/_shared/report/validate.ts';

export type AssistMode = 'format' | 'none';
export type TextShape = 'paragraphs' | 'ordered_list' | 'bullet_list' | 'lines' | 'sections' | 'merged_cell';
export interface FieldCheck { kind: string; group?: string }

export interface JudgementOutcome { key: string; label: string; sets?: Record<string, unknown> }

export interface TemplateFieldYaml {
  key: string; label: string; type?: string; source?: string; required?: boolean; extract?: Record<string, unknown>;
  /** D61: text assistant mode; default `format` for long_text, `none` otherwise (set by the loader). */
  assist?: AssistMode;
  /** D63: cross-verification kind and comparison group. */
  check?: FieldCheck;
  /** D68: false leaves the field out of the AI draft. */
  draft?: boolean;
  /** Derived by the loader from the report layout (long_text only). */
  text_shape?: TextShape;
  text_markup?: boolean;
  [k: string]: unknown;
}

export interface TemplateYaml {
  insurer_code: string;
  claim_type: string;
  variant?: string;
  name: string;
  intake_rules?: Record<string, unknown>;
  /** D68: outcomes the office chooses before the AI draft. */
  judgement?: { outcomes?: JudgementOutcome[] };
  /** D68: case-type instructions for the whole-report draft. */
  draft_prompt?: string;
  sections: Array<{
    key: string;
    title: string;
    categories?: string[];
    fields?: TemplateFieldYaml[];
  }>;
  [k: string]: unknown;
}

export const TEMPLATES_DIR = new URL('../../../config/templates/', import.meta.url).pathname;

export function readYaml<T>(path: string): T {
  return parse(readFileSync(path, 'utf8')) as T;
}

export function templateFiles(dir = TEMPLATES_DIR): string[] {
  return readdirSync(dir).filter((f) => f.endsWith('.yaml') && !f.startsWith('_')).sort().map((f) => join(dir, f));
}

/** Static checks before loading: unique keys, known categories, valid regexes. */
export function validateTemplate(t: TemplateYaml, categoryCodes: Set<string>): string[] {
  const errors: string[] = [];
  const keys = new Set<string>();
  const sections = new Set<string>();
  for (const s of t.sections ?? []) {
    if (sections.has(s.key)) errors.push(`duplicate section key ${s.key}`);
    sections.add(s.key);
    for (const c of s.categories ?? []) if (!categoryCodes.has(c)) errors.push(`unknown category ${c} in ${s.key}`);
    for (const f of s.fields ?? []) {
      if (keys.has(f.key)) errors.push(`duplicate field key ${f.key}`);
      keys.add(f.key);
      const re = (f.extract as { regex?: string } | undefined)?.regex;
      if (re) try { new RegExp(re, 'i'); } catch { errors.push(`bad regex in ${f.key}`); }
      errors.push(...validateFieldAttributes(f, s.key));
    }
  }
  errors.push(...validateJudgement(t));
  const p = (t.intake_rules as { subject_pattern?: string } | undefined)?.subject_pattern;
  if (p) try { new RegExp(p, 'i'); } catch { errors.push('bad subject_pattern'); }
  if (!keys.has('insurer_claim_no')) errors.push('template needs an insurer_claim_no field');
  return errors;
}

/** Shape returned by public.intake_config() for one template (ids supplied by the caller). */
export function toIntakeTemplate(t: TemplateYaml, ids: { id: string; insurer_id: string; version?: number }): IntakeTemplate {
  const fields = [];
  for (const s of t.sections) {
    for (const f of s.fields ?? []) {
      if ((f.source ?? 'office') !== 'intake') continue;
      fields.push({
        key: f.key,
        label: f.label,
        type: f.type ?? 'text',
        required: !!f.required,
        extract: (f.extract ?? {}) as IntakeTemplate['fields'][number]['extract'],
      });
    }
  }
  return {
    id: ids.id,
    insurer_id: ids.insurer_id,
    insurer_code: t.insurer_code,
    claim_type: t.claim_type,
    variant: t.variant ?? 'general',
    version: ids.version ?? 1,
    intake_rules: (t.intake_rules ?? {}) as IntakeTemplate['intake_rules'],
    fields,
  };
}

/** Test/dev config built from the YAML files (insurer ids = codes). */
export function configFromYaml(extra?: Partial<IntakeConfig>): IntakeConfig {
  const templates: IntakeTemplate[] = [];
  const insurers = new Map<string, { id: string; code: string; name: string; domains: string[] }>();
  for (const file of templateFiles()) {
    const t = readYaml<TemplateYaml>(file);
    const domains = ((t.intake_rules as { sender_domains?: string[] })?.sender_domains) ?? [];
    const ins = insurers.get(t.insurer_code) ?? { id: `ins-${t.insurer_code}`, code: t.insurer_code, name: t.insurer_code, domains: [] };
    for (const d of domains) if (!ins.domains.includes(d)) ins.domains.push(d);
    insurers.set(t.insurer_code, ins);
    templates.push(toIntakeTemplate(t, { id: `tpl-${t.insurer_code}-${t.claim_type}-${t.variant ?? 'general'}`, insurer_id: ins.id }));
  }
  return {
    internal_domains: ['toyaminvestigation.in'],
    internal_addresses: ['toyaminvestigation@gmail.com'],
    insurers: [...insurers.values()],
    templates,
    ...extra,
  };
}

// ---------------------------------------------------------------------------------------------
// Report layouts (D51, docs/13-report-layouts.md). A template names its layout file:
//   report_layout: layouts/icl-motor-od.yaml        (relative to the template file)
// Asset files in the layout (`assets: {letterhead: {file: assets/letterhead.png}}`, relative to the layout file)
// are embedded as base64 with their pixel size. The resolved layout travels inside the template JSON, so a layout
// change makes a new template version (cases keep theirs).

function safeRelative(base: string, rel: unknown, what: string): string {
  if (typeof rel !== 'string' || rel === '' || isAbsolute(rel) || normalize(rel).split(/[\\/]/).includes('..')) {
    throw new Error(`${what} must be a relative path inside config/templates (got ${JSON.stringify(rel)})`);
  }
  return join(base, rel);
}

/** Reads a layout object's `{file: …}` assets and embeds them. Returns errors instead of throwing. */
export function embedLayoutAssets(layout: unknown, baseDir: string): string[] {
  const errors: string[] = [];
  const assets = (layout as { assets?: Record<string, unknown> } | null)?.assets;
  if (!assets || typeof assets !== 'object') return errors;
  for (const [name, a] of Object.entries(assets)) {
    if (!a || typeof a !== 'object' || !('file' in a)) continue;
    try {
      const keys = Object.keys(a);
      if (keys.length !== 1) throw new Error('a file asset has only the key file');
      const path = safeRelative(baseDir, (a as { file: unknown }).file, `assets.${name}.file`);
      const bytes = new Uint8Array(readFileSync(path));
      const mime = sniffImage(bytes);
      const size = imageSize(bytes);
      if (!mime || !size) throw new Error(`${path} is not a readable JPEG or PNG`);
      assets[name] = { mime, width: size.width, height: size.height, data_base64: toBase64(bytes) };
    } catch (e) {
      errors.push(`$.assets.${name}: ${(e as Error).message}`);
    }
  }
  return errors;
}

/**
 * Resolves `report_layout` of a template (a file name, or an inline object), embeds assets and validates it against
 * the template's fields and sections. Returns the config with the layout object in place, plus errors.
 */
export function resolveTemplateLayout(t: TemplateYaml, templateFile: string): { config: TemplateYaml; errors: string[] } {
  const ref = t.report_layout;
  if (ref === undefined || ref === null) return { config: t, errors: [] };
  let layout: unknown;
  let baseDir = dirname(templateFile);
  const errors: string[] = [];
  try {
    if (typeof ref === 'string') {
      const path = safeRelative(baseDir, ref, 'report_layout');
      layout = readYaml<unknown>(path);
      baseDir = dirname(path);
    } else layout = structuredClone(ref);
  } catch (e) {
    return { config: t, errors: [`report_layout: ${(e as Error).message}`] };
  }
  errors.push(...embedLayoutAssets(layout, baseDir));
  if (errors.length === 0) {
    errors.push(...validateLayout(layout, templateInfo(t.sections ?? [])));
  }
  return { config: { ...t, report_layout: layout }, errors: errors.map((e) => `report_layout ${e}`) };
}

// ---------------------------------------------------------------------------------------------
// Category → field map (docs/09-template-model.md "Category → field map", docs/14 gap 26). A template names its map:
//   category_map: maps/icl-motor-od.yaml            (relative to the template file)
// The map file holds `categories: {<category code>: {<field key>: score}}` plus review metadata (`generated_by`,
// `reviewed`, `unmapped_fields`). Only the scores travel to the database, as `category_fields` in the template JSON
// (load_case_template() stores them in case_template_category_fields), so the scores are covered by config_sha256
// (a score change is a new template version) while flipping `reviewed` is not.

export interface CategoryMapFile {
  generated_by?: string;
  reviewed?: boolean;
  categories?: Record<string, Record<string, number> | null>;
  unmapped_fields?: string[];
}

export type CategoryFields = Record<string, Record<string, number>>;

export interface CategoryMapReport {
  /** Validation errors (unknown category / field, bad score): the load fails. */
  errors: string[];
  /** Template categories (and all others) that the map does not list at all: not reviewed yet. */
  missingCategories: string[];
  /** Categories listed with `{}`: reviewed, evidence for no field. */
  emptyCategories: string[];
  /** Fields no category maps to and not listed in unmapped_fields: not reviewed yet. */
  unreviewedFields: string[];
  /** Fields listed in unmapped_fields. */
  acceptedUnmappedFields: string[];
  pairs: number;
}

export function templateFieldKeys(t: TemplateYaml): string[] {
  return (t.sections ?? []).flatMap((s) => (s.fields ?? []).map((f) => f.key));
}

/** Validates a map file against the template's fields and the category codes; pure. */
export function checkCategoryMap(map: CategoryMapFile, t: TemplateYaml, categoryCodes: Iterable<string>): CategoryMapReport {
  const codes = [...categoryCodes];
  const known = new Set(codes);
  const fields = templateFieldKeys(t);
  const fieldSet = new Set(fields);
  const errors: string[] = [];
  const mapped = new Set<string>();
  const cats = map.categories ?? {};
  let pairs = 0;
  if (typeof cats !== 'object' || Array.isArray(cats)) errors.push('categories must be a map of category code → {field: score}');
  const emptyCategories: string[] = [];
  for (const [code, entry] of Object.entries(cats ?? {})) {
    if (!known.has(code)) errors.push(`unknown category ${code}`);
    if (entry === null || (typeof entry === 'object' && !Array.isArray(entry) && Object.keys(entry).length === 0)) {
      emptyCategories.push(code);
      continue;
    }
    if (typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${code}: must be a map of field key → score`);
      continue;
    }
    for (const [key, score] of Object.entries(entry)) {
      if (!fieldSet.has(key)) errors.push(`${code}: unknown field ${key}`);
      if (typeof score !== 'number' || !(score > 0 && score <= 1)) errors.push(`${code}.${key}: score must be a number in (0, 1]`);
      mapped.add(key);
      pairs += 1;
    }
  }
  const accepted = map.unmapped_fields ?? [];
  if (!Array.isArray(accepted)) errors.push('unmapped_fields must be a list of field keys');
  const acceptedSet = new Set(Array.isArray(accepted) ? accepted : []);
  for (const key of acceptedSet) {
    if (!fieldSet.has(key)) errors.push(`unmapped_fields: unknown field ${key}`);
    else if (mapped.has(key)) errors.push(`unmapped_fields: ${key} is mapped by a category`);
  }
  return {
    errors,
    missingCategories: codes.filter((c) => !(c in (cats ?? {}))),
    emptyCategories,
    unreviewedFields: fields.filter((k) => !mapped.has(k) && !acceptedSet.has(k)),
    acceptedUnmappedFields: fields.filter((k) => acceptedSet.has(k)),
    pairs,
  };
}

/** Only the non-empty scores, in file order: what load_case_template() receives as `category_fields`. */
export function categoryFieldsOf(map: CategoryMapFile): CategoryFields {
  const out: CategoryFields = {};
  for (const [code, entry] of Object.entries(map.categories ?? {})) {
    if (entry && typeof entry === 'object' && Object.keys(entry).length) out[code] = { ...entry };
  }
  return out;
}

/** Reads the map file named by `category_map`. Throws on a bad path or unreadable YAML. */
export function readCategoryMap(t: TemplateYaml, templateFile: string): CategoryMapFile | null {
  const ref = t.category_map;
  if (ref === undefined || ref === null) return null;
  const path = safeRelative(dirname(templateFile), ref, 'category_map');
  return readYaml<CategoryMapFile>(path) ?? {};
}

/**
 * Resolves `category_map` of a template: validates the map against the template and the categories and replaces
 * the file reference by `category_fields` (scores only). Returns the config plus errors.
 */
export function resolveCategoryMap(
  t: TemplateYaml, templateFile: string, categoryCodes: Iterable<string>,
): { config: TemplateYaml; errors: string[] } {
  if (t.category_map === undefined || t.category_map === null) return { config: t, errors: [] };
  let map: CategoryMapFile | null;
  try {
    map = readCategoryMap(t, templateFile);
  } catch (e) {
    return { config: t, errors: [`category_map: ${(e as Error).message}`] };
  }
  const report = checkCategoryMap(map ?? {}, t, categoryCodes);
  const { category_map: _ref, ...rest } = t;
  return {
    config: { ...rest, category_fields: categoryFieldsOf(map ?? {}) },
    errors: report.errors.map((e) => `category_map ${e}`),
  };
}

/** Resolvers in the order the loaders use: layout, map, then field attributes. */
export function resolveTemplate(
  t: TemplateYaml, templateFile: string, categoryCodes: Iterable<string>,
): { config: TemplateYaml; errors: string[] } {
  const a = resolveTemplateLayout(t, templateFile);
  const b = resolveCategoryMap(a.config, templateFile, categoryCodes);
  return { config: resolveFieldAttributes(b.config), errors: [...a.errors, ...b.errors] };
}

// ---------------------------------------------------------------------------------------------
// Field attributes (D61 assist, D63 check; docs/17 "Template attributes", docs/09). `assist` and `check` are written
// in the YAML; the loader validates them, fills the `assist` default and derives `text_shape` / `text_markup` of every
// long_text field from the report layout. All four travel in the field's JSON (a change is a new template version).

export const ASSIST_MODES: readonly AssistMode[] = ['format', 'none'];
export const CHECK_KINDS: readonly string[] = [
  'date', 'datetime', 'amount', 'reg_no', 'chassis_no', 'engine_no', 'policy_no', 'claim_no', 'name',
];
const DATE_KINDS = ['date', 'datetime'];
const DATE_COMPATIBLE_TYPES = ['date', 'datetime', 'text'];

const OUTCOME_KEY = /^[a-z][a-z0-9_]{1,40}$/;

/** Value `v` is valid for `f` (or null = empty); pure. Returns an error text or ''. */
function setsValueError(f: TemplateFieldYaml, v: unknown): string {
  if (v === null) return '';
  const type = f.type ?? 'text';
  const opts = Array.isArray(f.options) ? (f.options as unknown[]) : [];
  switch (type) {
    case 'choice': return typeof v === 'string' && opts.includes(v) ? '' : `must be one of ${opts.join(', ')}`;
    case 'multi_choice': return Array.isArray(v) && v.every((x) => opts.includes(x)) ? '' : 'must be a list of options';
    case 'boolean': return v === 'Yes' || v === 'No' ? '' : 'must be Yes or No';
    case 'text': return typeof v === 'string' && v.length <= 4000 ? '' : 'must be text up to 4000 characters';
    case 'long_text': return typeof v === 'string' && v.length <= 20000 ? '' : 'must be text up to 20000 characters';
    case 'date': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? '' : 'must be a date yyyy-mm-dd';
    default: return `fields of type ${type} cannot be set by an outcome`;
  }
}

/** D68: `judgement` and `draft_prompt` of a template; pure. */
export function validateJudgement(t: TemplateYaml): string[] {
  const errors: string[] = [];
  const j = t.judgement as unknown;
  const hasPrompt = t.draft_prompt !== undefined;
  if (j === undefined) {
    if (hasPrompt) errors.push('draft_prompt is refused without judgement');
    return errors;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return ['judgement must be {outcomes: [...]}'];
  const extra = Object.keys(j).filter((k) => k !== 'outcomes');
  if (extra.length) errors.push(`judgement: unknown key ${extra.join(', ')}`);
  if (!hasPrompt) errors.push('judgement needs a draft_prompt');
  else if (typeof t.draft_prompt !== 'string' || t.draft_prompt.trim().length < 1 || t.draft_prompt.length > 8000) {
    errors.push('draft_prompt must be 1 to 8000 characters');
  }
  const outcomes = (j as { outcomes?: unknown }).outcomes;
  if (!Array.isArray(outcomes) || outcomes.length < 2 || outcomes.length > 6) {
    errors.push('judgement.outcomes must be 2 to 6 items');
    return errors;
  }
  const fields = new Map<string, TemplateFieldYaml>();
  for (const s of t.sections ?? []) for (const f of s.fields ?? []) fields.set(f.key, f);
  const seen = new Set<string>();
  for (const [i, o] of outcomes.entries()) {
    const at = `judgement.outcomes[${i}]`;
    if (!o || typeof o !== 'object' || Array.isArray(o)) { errors.push(`${at}: must be {key, label, sets?}`); continue; }
    const oo = o as Record<string, unknown>;
    const bad = Object.keys(oo).filter((k) => !['key', 'label', 'sets'].includes(k));
    if (bad.length) errors.push(`${at}: unknown key ${bad.join(', ')}`);
    if (typeof oo.key !== 'string' || !OUTCOME_KEY.test(oo.key)) errors.push(`${at}: key must match ${OUTCOME_KEY}`);
    else if (seen.has(oo.key)) errors.push(`${at}: duplicate key ${oo.key}`);
    else seen.add(oo.key);
    if (typeof oo.label !== 'string' || oo.label.length < 1 || oo.label.length > 80) errors.push(`${at}: label must be 1 to 80 characters`);
    if (oo.sets === undefined) continue;
    if (!oo.sets || typeof oo.sets !== 'object' || Array.isArray(oo.sets)) { errors.push(`${at}: sets must be a map of field key → value`); continue; }
    for (const [k, v] of Object.entries(oo.sets)) {
      const f = fields.get(k);
      if (!f) { errors.push(`${at}: sets names unknown field ${k}`); continue; }
      if (f.draft === false) errors.push(`${at}: sets field ${k} may not be draft: false`);
      const e = setsValueError(f, v);
      if (e) errors.push(`${at}: sets ${k} ${e}`);
    }
  }
  return errors;
}

/** Static checks of one field's `assist` / `draft` / `check`; pure. */
export function validateFieldAttributes(f: TemplateFieldYaml, _sectionKey?: string): string[] {
  const errors: string[] = [];
  const type = f.type ?? 'text';
  if (f.assist !== undefined) {
    if ((f.assist as string) === 'draft') errors.push(`${f.key}: assist draft was removed (D68): the whole report is drafted; use draft: false to exclude a field`);
    else if (!ASSIST_MODES.includes(f.assist)) errors.push(`${f.key}: assist must be one of ${ASSIST_MODES.join(', ')}`);
    else if (f.assist !== 'none' && type !== 'long_text') errors.push(`${f.key}: assist ${f.assist} is only for long_text fields`);
  }
  if (f.draft !== undefined && f.draft !== false) errors.push(`${f.key}: draft may only be false`);
  if (f.check !== undefined) {
    const c = f.check as Partial<FieldCheck> | null;
    if (!c || typeof c !== 'object' || Array.isArray(c)) errors.push(`${f.key}: check must be {kind, group?}`);
    else {
      if (typeof c.kind !== 'string' || !CHECK_KINDS.includes(c.kind)) errors.push(`${f.key}: check.kind must be one of ${CHECK_KINDS.join(', ')}`);
      else if (DATE_KINDS.includes(c.kind) && !DATE_COMPATIBLE_TYPES.includes(type)) errors.push(`${f.key}: check.kind ${c.kind} needs a date, datetime or text field`);
      if (c.group !== undefined && (typeof c.group !== 'string' || !/^[a-z][a-z0-9_]*$/.test(c.group))) errors.push(`${f.key}: check.group must be snake_case`);
      const extra = Object.keys(c).filter((k) => k !== 'kind' && k !== 'group');
      if (extra.length) errors.push(`${f.key}: unknown check key ${extra.join(', ')}`);
    }
  }
  return errors;
}

const SHAPE_RANK: Record<TextShape, number> = { paragraphs: 0, merged_cell: 1, lines: 2, sections: 2, bullet_list: 3, ordered_list: 3 };
const FIELD_REF = /\{\{\s*field\.([A-Za-z0-9_]+)\s*\}\}/g;

/** Text shape and markup flag per field key, read from a resolved report layout (docs/17 table). */
export function layoutTextShapes(layout: unknown): { shapes: Map<string, TextShape>; markup: Set<string> } {
  const shapes = new Map<string, TextShape>();
  const markup = new Set<string>();
  const setShape = (key: unknown, shape: TextShape) => {
    if (typeof key !== 'string') return;
    const cur = shapes.get(key);
    if (!cur || SHAPE_RANK[shape] > SHAPE_RANK[cur]) shapes.set(key, shape);
  };
  const refs = (text: unknown): string[] =>
    typeof text === 'string' ? [...text.matchAll(FIELD_REF)].map((m) => m[1]) : [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (o.type === 'list' && typeof o.field === 'string') {
      setShape(o.field, o.ordered === true ? 'ordered_list' : 'bullet_list');
      if (o.markup === true) markup.add(o.field);
    }
    const rep = o.repeat as Record<string, unknown> | undefined;
    if (rep && typeof rep === 'object' && typeof rep.field === 'string') {
      if (rep.split === 'sections') setShape(rep.field, 'sections');
      else if (rep.split === 'auto') setShape(rep.field, 'lines');
    }
    const cellRefs = refs(o.text);
    for (const k of cellRefs) {
      if (typeof o.rowspan === 'number' && o.rowspan > 1) setShape(k, 'merged_cell');
      if (o.markup === true) markup.add(k);
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(layout);
  return { shapes, markup };
}

/** Fills `assist` and the layout-derived `text_shape` / `text_markup`; returns a new config (input untouched). */
export function resolveFieldAttributes(t: TemplateYaml): TemplateYaml {
  const { shapes, markup } = layoutTextShapes(t.report_layout);
  return {
    ...t,
    sections: (t.sections ?? []).map((s) => ({
      ...s,
      ...(s.fields ? {
        fields: s.fields.map((f) => {
          const long = (f.type ?? 'text') === 'long_text';
          const out: TemplateFieldYaml = { ...f, assist: f.assist ?? (long ? 'format' : 'none') };
          if (long) {
            out.text_shape = shapes.get(f.key) ?? 'paragraphs';
            out.text_markup = markup.has(f.key);
          }
          return out;
        }),
      } : {}),
    })),
  };
}
