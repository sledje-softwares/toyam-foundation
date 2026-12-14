// config/agreements/*.yaml → the JSON stored by public.load_fe_agreement_template() (D85, docs/22-fe-agreement.md
// "Agreement template"). One file per agreement key; `version` is explicit (raise it for every change: a loaded version
// cannot be loaded again with other content).
//
// Stored object (fe_agreement_templates.layout jsonb):
//   { name, draft, fields: [{key, label, type}], photos: [{key, title}], layout: <ReportLayout, assets embedded> }
// The office web (apps/web/lib/fe-agreement) binds `fields` and the annexure `photos` and renders `layout` with the
// report writers (pdfmake in the reviewer's browser). Asset files (`{file: assets/x.png}`) are read from
// config/templates/layouts/, where the firm's letterhead, logo and seal already live.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { templateInfo, validateLayout } from '../../../supabase/functions/_shared/report/validate.ts';
import { embedLayoutAssets, readYaml } from './template-config.ts';

export const AGREEMENTS_DIR = new URL('../../../config/agreements/', import.meta.url).pathname;
/** Base of `{file: …}` assets: the report layouts' folder (assets/toyam-seal.png etc.). */
export const AGREEMENT_ASSETS_BASE = new URL('../../../config/templates/layouts/', import.meta.url).pathname;

/** Values the office web always binds (apps/web/lib/fe-agreement/bind.ts); a template may use any of them. */
export const AGREEMENT_FIELD_KEYS = [
  'full_name', 'father_or_spouse_name', 'address', 'dob', 'pan_no', 'aadhaar_masked', 'mobile', 'start_date', 'place',
  'agreement_date', 'agreement_ref',
] as const;
/** Annexure sections the office web fills with the accepted card photos. */
export const AGREEMENT_PHOTO_KEYS = ['aadhaar_front', 'aadhaar_back', 'pan'] as const;

const FIELD_TYPES = new Set(['text', 'long_text', 'date']);
const TOP_KEYS = new Set(['key', 'version', 'name', 'draft', 'fields', 'photos', 'layout']);

export interface AgreementField { key: string; label: string; type?: string }
export interface AgreementPhoto { key: string; title: string }
export interface AgreementYaml {
  key: string;
  version: number;
  name: string;
  draft?: boolean;
  fields: AgreementField[];
  photos: AgreementPhoto[];
  layout: Record<string, unknown>;
}
/** What load_fe_agreement_template() stores as `layout`. */
export interface AgreementStored {
  name: string;
  draft: boolean;
  fields: AgreementField[];
  photos: AgreementPhoto[];
  layout: Record<string, unknown>;
}

export function agreementFiles(dir = AGREEMENTS_DIR): string[] {
  return readdirSync(dir).filter((f) => f.endsWith('.yaml') && !f.startsWith('_')).sort().map((f) => join(dir, f));
}

/** Footer text of a layout as one string (placeholders kept), for the page-code checks. */
function footerText(layout: Record<string, unknown>): string {
  return JSON.stringify(layout.footer ?? []);
}

/**
 * Validates an agreement file and embeds its assets. Returns the key, version and stored object, plus errors (empty
 * when it may be loaded). Checks: top-level keys, key / version format, known field and photo keys (no duplicates),
 * the layout against those fields and photo sections (report layout validator), a footer that prints the page code
 * and `page k of N` on every page, a seal asset, and the photo sections used by the body.
 */
export function resolveAgreement(raw: unknown, baseDir = AGREEMENT_ASSETS_BASE): {
  key: string; version: number; stored: AgreementStored; errors: string[];
} {
  const errors: string[] = [];
  const y = (raw && typeof raw === 'object' ? raw : {}) as Partial<AgreementYaml> & Record<string, unknown>;
  for (const k of Object.keys(y)) if (!TOP_KEYS.has(k)) errors.push(`unknown key "${k}"`);
  const key = typeof y.key === 'string' ? y.key : '';
  if (!/^[a-z0-9][a-z0-9_-]{1,60}$/.test(key)) errors.push('key must be lower-case letters, digits, - or _ (2-61)');
  const version = typeof y.version === 'number' ? y.version : NaN;
  if (!Number.isInteger(version) || version < 1 || version > 10000) errors.push('version must be a whole number 1 to 10000');
  if (typeof y.name !== 'string' || y.name.trim().length < 3 || y.name.length > 200) errors.push('name must be 3 to 200 characters');
  if (y.draft !== undefined && typeof y.draft !== 'boolean') errors.push('draft must be true or false');

  const fields: AgreementField[] = [];
  const known = new Set<string>(AGREEMENT_FIELD_KEYS);
  const seen = new Set<string>();
  if (!Array.isArray(y.fields) || y.fields.length === 0) errors.push('fields must be a non-empty list');
  for (const [i, f] of (Array.isArray(y.fields) ? y.fields : []).entries()) {
    const o = (f ?? {}) as Partial<AgreementField>;
    const where = `fields[${i}]`;
    if (typeof o.key !== 'string' || !known.has(o.key)) {
      errors.push(`${where}: key must be one of ${AGREEMENT_FIELD_KEYS.join(', ')}`);
      continue;
    }
    if (seen.has(o.key)) errors.push(`${where}: duplicate key ${o.key}`);
    seen.add(o.key);
    if (typeof o.label !== 'string' || !o.label.trim()) errors.push(`${where}: label is required`);
    if (o.type !== undefined && !FIELD_TYPES.has(o.type)) errors.push(`${where}: type must be text, long_text or date`);
    fields.push({ key: o.key, label: String(o.label ?? ''), type: o.type ?? 'text' });
  }
  if (!seen.has('agreement_ref')) errors.push('fields must include agreement_ref (the page code printed in the footer)');

  const photos: AgreementPhoto[] = [];
  const photoKeys = new Set<string>(AGREEMENT_PHOTO_KEYS);
  for (const [i, p] of (Array.isArray(y.photos) ? y.photos : []).entries()) {
    const o = (p ?? {}) as Partial<AgreementPhoto>;
    if (typeof o.key !== 'string' || !photoKeys.has(o.key)) {
      errors.push(`photos[${i}]: key must be one of ${AGREEMENT_PHOTO_KEYS.join(', ')}`);
      continue;
    }
    if (photos.some((x) => x.key === o.key)) errors.push(`photos[${i}]: duplicate key ${o.key}`);
    photos.push({ key: o.key, title: typeof o.title === 'string' ? o.title : o.key });
  }

  const layout = (y.layout && typeof y.layout === 'object' ? structuredClone(y.layout) : null) as Record<string, unknown> | null;
  if (!layout) errors.push('layout is required');
  else {
    const assetErrors = embedLayoutAssets(layout, baseDir);
    errors.push(...assetErrors.map((e) => `layout ${e}`));
    if (assetErrors.length === 0) {
      const info = templateInfo([{ key: 'agreement', fields }, ...photos.map((p) => ({ key: p.key, fields: [] }))]);
      errors.push(...validateLayout(layout, info).map((e) => `layout ${e}`));
    }
    const foot = footerText(layout);
    if (!foot.includes('{{field.agreement_ref}}')) errors.push('layout footer must print {{field.agreement_ref}} (the page code) on every page');
    if (!foot.includes('{{page}}') || !foot.includes('{{pages}}')) errors.push('layout footer must print {{page}} and {{pages}} ("page k of N")');
    if (!/signature/i.test(foot)) errors.push('layout footer must carry the signature line of the field executive');
    const assets = (layout.assets ?? {}) as Record<string, unknown>;
    if (!assets.seal) errors.push('layout assets must include seal (the firm signs with its seal)');
  }

  const stored: AgreementStored = {
    name: typeof y.name === 'string' ? y.name : '',
    draft: y.draft === true,
    fields,
    photos,
    layout: layout ?? {},
  };
  return { key, version, stored, errors };
}

/** Reads and resolves one agreement file. */
export function readAgreement(file: string): ReturnType<typeof resolveAgreement> {
  return resolveAgreement(readYaml<unknown>(file));
}
