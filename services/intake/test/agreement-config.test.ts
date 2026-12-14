// D85 piece C: the field executive agreement template (config/agreements/*.yaml) as the loader resolves it, and one
// real render with the pdfmake BROWSER build (the one the office web's worker loads). Fictional data only.
// Set AGREEMENT_OUT_DIR to keep the rendered PDF (e.g. `pdftoppm -r 50 -png` it to look at the pages).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createReportRenderer, type PdfMakeLike } from '../../../supabase/functions/_shared/report/files.ts';
import type { ReportLayout } from '../../../supabase/functions/_shared/report/spec.ts';
import type { ReportData } from '../../../supabase/functions/_shared/report/bind.ts';
import { AGREEMENT_FIELD_KEYS, agreementFiles, readAgreement, resolveAgreement } from '../src/agreement-config.ts';
import { readYaml } from '../src/template-config.ts';
import { photoA, photoB } from './report-helpers.ts';

const require = createRequire(import.meta.url);
const FONTS_DIR = new URL('../../../apps/web/public/fonts/', import.meta.url).pathname;
const FILE = new URL('../../../config/agreements/fe-joining.yaml', import.meta.url).pathname;

function browserPdfmake(): PdfMakeLike {
  const path = require.resolve('pdfmake/build/pdfmake.js');
  delete require.cache[path];
  return require(path) as PdfMakeLike;
}

/** Pages of a pdfmake / pdfkit PDF (the page tree's /Count). */
function pageCount(pdf: Uint8Array): number {
  const s = new TextDecoder('latin1').decode(pdf);
  const m = /\/Type\s*\/Pages[\s\S]{0,300}?\/Count\s+(\d+)/.exec(s);
  return m ? Number(m[1]) : (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
}

const raw = () => readYaml<Record<string, unknown>>(FILE);

describe('agreement template (config/agreements)', () => {
  it('every file resolves without errors, with the seal embedded', () => {
    const files = agreementFiles();
    assert.ok(files.length >= 1);
    for (const f of files) {
      const r = readAgreement(f);
      assert.deepEqual(r.errors, [], f);
      const seal = (r.stored.layout.assets as Record<string, { data_base64?: string; mime?: string }>).seal;
      assert.equal(seal.mime, 'image/png');
      assert.ok((seal.data_base64 ?? '').length > 100);
    }
  });

  it('fe-joining v1 is marked DRAFT and binds the documented fields and three annexure photos', () => {
    const r = readAgreement(FILE);
    assert.equal(r.key, 'fe-joining');
    assert.equal(r.stored.draft, true);
    assert.deepEqual(r.stored.fields.map((f) => f.key).sort(), [...AGREEMENT_FIELD_KEYS].sort());
    assert.deepEqual(r.stored.photos.map((p) => p.key), ['aadhaar_front', 'aadhaar_back', 'pan']);
    assert.match(JSON.stringify(r.stored.layout.header), /DRAFT/);
  });

  it('refuses an unknown field, a footer without the page code, and a layout without a seal', () => {
    const y = raw();
    (y.fields as unknown[]).push({ key: 'aadhaar_number', label: 'Aadhaar' });
    assert.ok(resolveAgreement(y).errors.some((e) => /fields\[\d+\]: key must be one of/.test(e)));

    const y2 = raw();
    (y2.layout as Record<string, unknown>).footer = [{ type: 'paragraph', text: 'page {{page}} of {{pages}}' }];
    const e2 = resolveAgreement(y2).errors;
    assert.ok(e2.some((e) => /agreement_ref/.test(e)));
    assert.ok(e2.some((e) => /signature/.test(e)));

    const y3 = raw();
    const lay = y3.layout as Record<string, Record<string, unknown>>;
    delete lay.assets.seal;
    assert.ok(resolveAgreement(y3).errors.some((e) => /seal/.test(e)));
  });

  it('refuses a placeholder of a field it does not declare', () => {
    const y = raw();
    y.fields = (y.fields as Array<{ key: string }>).filter((f) => f.key !== 'mobile');
    assert.ok(resolveAgreement(y).errors.some((e) => /mobile/.test(e)));
  });

  it('refuses an asset path outside config/templates/layouts', () => {
    const y = raw();
    ((y.layout as Record<string, Record<string, unknown>>).assets).seal = { file: '../../secrets.png' };
    assert.ok(resolveAgreement(y).errors.some((e) => /assets\.seal/.test(e)));
  });

  it('renders with the browser pdfmake build: body + annexure, page code on every page', async () => {
    const r = readAgreement(FILE);
    const fields: ReportData['fields'] = {};
    const values: Record<string, string> = {
      full_name: 'Asha Example', father_or_spouse_name: 'Ravi Example', address: '12 Sample Lane\nRanchi 834001',
      dob: '1994-05-17', pan_no: 'ABCDE1234F', aadhaar_masked: 'XXXX XXXX 1234', mobile: '+91 90000 00000',
      start_date: '2099-01-15', place: '', agreement_date: '2099-01-10', agreement_ref: 'A-7E5000-v1-0a1b2c3d',
    };
    for (const f of r.stored.fields) fields[f.key] = { type: f.type ?? 'text', label: f.label, value: values[f.key] || null };
    const img = (b: Uint8Array) => ({ bytes: b, mime: 'image/jpeg' as const });
    const data: ReportData = {
      case: { case_ref: 'A-7E5000-v1' },
      fields,
      photos: {
        aadhaar_front: [{ caption: 'Aadhaar card (front)', image: img(photoA()) }],
        aadhaar_back: [{ caption: 'Aadhaar card (back)', image: img(photoB()) }],
        pan: [{ caption: 'PAN card', image: img(photoA()) }],
      },
    };
    const renderer = createReportRenderer({
      pdfmake: browserPdfmake(),
      loadFont: async (f) => new Uint8Array(readFileSync(join(FONTS_DIR, f))),
    });
    const out = await renderer.render({
      layout: r.stored.layout as unknown as ReportLayout, data, formats: ['pdf'], now: new Date('2099-01-10T06:45:00Z'),
    });
    assert.deepEqual(out.warnings, []);
    const pdf = out.files[0].bytes;
    assert.equal(new TextDecoder('latin1').decode(pdf.slice(0, 5)), '%PDF-');
    const pages = pageCount(pdf);
    assert.ok(pages >= 3 && pages <= 6, `pages ${pages}`);
    if (process.env.AGREEMENT_OUT_DIR) writeFileSync(join(process.env.AGREEMENT_OUT_DIR, 'fe-joining.pdf'), pdf);
  });
});
