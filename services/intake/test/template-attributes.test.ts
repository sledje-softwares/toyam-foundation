// Field attributes assist (D61) and check (D63), derived text shapes (docs/09, docs/17).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CHECK_KINDS, TEMPLATES_DIR, type TemplateYaml, layoutTextShapes, readYaml, resolveFieldAttributes,
  resolveTemplate, templateFiles, validateTemplate,
} from '../src/template-config.ts';

const codes = new Set(readYaml<Array<{ code: string }>>(`${TEMPLATES_DIR}_categories.yaml`).map((c) => c.code));

function tpl(fields: Array<Record<string, unknown>>, sectionKey = 's'): TemplateYaml {
  return {
    insurer_code: 'X', claim_type: 'motor', name: 'x',
    sections: [{ key: sectionKey, title: 'S', fields: [{ key: 'insurer_claim_no', label: 'Claim' }, ...fields] as never }],
  };
}
const errs = (t: TemplateYaml) => validateTemplate(t, codes);

describe('assist attribute', () => {
  it('refuses assist draft with the D68 message', () => {
    assert.match(errs(tpl([{ key: 'brief_remarks', label: 'B', type: 'long_text', assist: 'draft' }])).join(), /assist draft was removed \(D68\): the whole report is drafted; use draft: false to exclude a field/);
    assert.deepEqual(errs(tpl([{ key: 'conclusion', label: 'C', type: 'long_text', assist: 'format' }])), []);
  });
  it('refuses draft / format on other types and unknown values', () => {
    assert.match(errs(tpl([{ key: 'a', label: 'A', assist: 'format' }])).join(), /only for long_text/);
    assert.deepEqual(errs(tpl([{ key: 'a', label: 'A', assist: 'none' }])), []);
    assert.match(errs(tpl([{ key: 'a', label: 'A', type: 'long_text', assist: 'auto' }])).join(), /assist must be/);
  });
  it('defaults to format for long_text and none otherwise', () => {
    const r = resolveFieldAttributes(tpl([{ key: 'a', label: 'A', type: 'long_text' }, { key: 'b', label: 'B', type: 'date' }]));
    const f = r.sections[0].fields!;
    assert.equal(f[1].assist, 'format');
    assert.equal(f[2].assist, 'none');
    assert.equal(f[2].text_shape, undefined);
    assert.equal(f[1].text_shape, 'paragraphs');
    assert.equal(f[1].text_markup, false);
  });
});

describe('check attribute', () => {
  it('validates kind, group and date field types', () => {
    assert.deepEqual(errs(tpl([{ key: 'd', label: 'D', type: 'date', check: { kind: 'date', group: 'loss_date' } }])), []);
    assert.deepEqual(errs(tpl([{ key: 'n', label: 'N', check: { kind: 'name' } }])), []);
    assert.match(errs(tpl([{ key: 'n', label: 'N', check: { kind: 'colour' } }])).join(), /check.kind/);
    assert.match(errs(tpl([{ key: 'n', label: 'N', type: 'number', check: { kind: 'date' } }])).join(), /needs a date/);
    assert.match(errs(tpl([{ key: 'n', label: 'N', check: { kind: 'name', group: 'Bad Group' } }])).join(), /snake_case/);
    assert.match(errs(tpl([{ key: 'n', label: 'N', check: { kind: 'name', foo: 1 } }])).join(), /unknown check key/);
    assert.match(errs(tpl([{ key: 'n', label: 'N', check: 'name' }])).join(), /check must be/);
    assert.ok(CHECK_KINDS.includes('amount'));
  });
});

describe('text shapes from the layout', () => {
  it('derives list, lines, sections, merged cell and markup', () => {
    const layout = {
      blocks: [
        { type: 'list', field: 'findings', ordered: true },
        { type: 'list', field: 'observations', ordered: false },
        { repeat: { field: 'statements', split: 'sections' } },
        { repeat: { field: 'docs', split: 'auto' } },
        { type: 'paragraph', text: '{{field.case_summary}}', markup: true },
      ],
      rows: [{ text: '{{field.break_in}}', rowspan: 4 }, { text: '{{field.plain}}' }],
    };
    const { shapes, markup } = layoutTextShapes(layout);
    assert.equal(shapes.get('findings'), 'ordered_list');
    assert.equal(shapes.get('observations'), 'bullet_list');
    assert.equal(shapes.get('statements'), 'sections');
    assert.equal(shapes.get('docs'), 'lines');
    assert.equal(shapes.get('break_in'), 'merged_cell');
    assert.equal(shapes.has('plain'), false);
    assert.deepEqual([...markup], ['case_summary']);
  });
});

describe('shipped templates', () => {
  const resolved = templateFiles().map((file) => {
    const { config, errors } = resolveTemplate(readYaml<TemplateYaml>(file), file, codes);
    return { file, config, errors: [...errors, ...validateTemplate(config, codes)] };
  });
  it('load without errors', () => {
    for (const r of resolved) assert.deepEqual(r.errors, [], r.file);
  });
  it('annotate all 73 long_text fields with assist format', () => {
    let longText = 0;
    for (const r of resolved) {
      for (const f of r.config.sections.flatMap((s) => s.fields ?? []).filter((x) => x.type === 'long_text')) {
        longText += 1;
        assert.equal(f.assist, 'format', `${f.key} assist`);
        assert.ok(f.text_shape, `${f.key} text_shape`);
      }
    }
    assert.equal(longText, 73);
  });
  it('derives the documented shapes', () => {
    const by = (t: string) => Object.fromEntries(resolved.find((r) => r.file.endsWith(`${t}.yaml`))!.config.sections
      .flatMap((s) => s.fields ?? []).map((f) => [f.key, f]));
    const od = by('igi-motor-od');
    assert.equal(od.statements.text_shape, 'sections');
    assert.equal(od.findings.text_shape, 'ordered_list');
    assert.equal(od.documents_collected.text_shape, 'lines');
    assert.equal(od.conclusion.text_markup, true);
    assert.equal(od.fir_narration.text_shape, 'merged_cell');
    const icl = by('icl-motor-od');
    assert.equal(icl.observations.text_shape, 'bullet_list');
    assert.equal(icl.case_summary.text_markup, true);
    assert.equal(icl.final_conclusion.text_markup, true);
    assert.equal(icl.date_of_loss.check?.kind, 'date');
  });
});

describe('judgement, draft_prompt and draft: false (D68)', () => {
  const withJ = (j: unknown, prompt: unknown = 'Instructions.', fields: Array<Record<string, unknown>> = []) => ({
    ...tpl([{ key: 'status', label: 'S', type: 'choice', options: ['A', 'B'] }, { key: 'note', label: 'N' }, ...fields]),
    judgement: j, draft_prompt: prompt,
  }) as unknown as TemplateYaml;
  const two = [{ key: 'yes', label: 'Yes', sets: { status: 'A', note: null } }, { key: 'no', label: 'No', sets: { status: 'B' } }];
  it('accepts valid outcomes', () => {
    assert.deepEqual(errs(withJ({ outcomes: two })), []);
  });
  it('needs the prompt with judgement and refuses it without', () => {
    const noPrompt = withJ({ outcomes: two });
    delete noPrompt.draft_prompt;
    assert.match(errs(noPrompt).join(), /needs a draft_prompt/);
    assert.match(errs({ ...tpl([]), draft_prompt: 'x' }).join(), /refused without judgement/);
    assert.match(errs(withJ({ outcomes: two }, '')).join(), /1 to 8000/);
    assert.match(errs(withJ({ outcomes: two }, 'x'.repeat(8001))).join(), /1 to 8000/);
  });
  it('checks count, keys, labels and sets', () => {
    assert.match(errs(withJ({ outcomes: [two[0]] })).join(), /2 to 6/);
    assert.match(errs(withJ({ outcomes: [two[0], { key: 'Bad', label: 'x' }] })).join(), /key must match/);
    assert.match(errs(withJ({ outcomes: [two[0], { key: 'yes', label: 'x' }] })).join(), /duplicate key/);
    assert.match(errs(withJ({ outcomes: [two[0], { key: 'no', label: '' }] })).join(), /label must be/);
    assert.match(errs(withJ({ outcomes: [two[0], { key: 'no', label: 'x', sets: { status: 'C' } }] })).join(), /sets status/);
    assert.match(errs(withJ({ outcomes: [two[0], { key: 'no', label: 'x', sets: { nope: 'C' } }] })).join(), /unknown field/);
    assert.match(errs(withJ({ outcomes: [two[0], { key: 'no', label: 'x', extra: 1 }] })).join(), /unknown key/);
  });
  it('refuses sets on a draft: false field and bad draft values', () => {
    const t = withJ({ outcomes: two }, 'p', [{ key: 'other', label: 'O', draft: false }]);
    assert.deepEqual(errs(t), []);
    t.sections[0].fields!.find((f) => f.key === 'status')!.draft = false;
    assert.match(errs(t).join(), /draft: false/);
    assert.match(errs(tpl([{ key: 'a', label: 'A', draft: true }])).join(), /draft may only be false/);
  });
  it('shipped templates have 3 outcomes and a prompt under 3000 characters', () => {
    for (const file of templateFiles()) {
      const t = readYaml<TemplateYaml>(file);
      assert.equal(t.judgement?.outcomes?.length, 3, file);
      assert.ok(t.draft_prompt && t.draft_prompt.length < 3000, file);
    }
  });
});
