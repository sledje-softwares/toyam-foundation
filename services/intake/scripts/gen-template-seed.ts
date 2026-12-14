// Rewrites the generated blocks of supabase/seed.sql from config/templates (local dev seed only).
//
//   node scripts/gen-template-seed.ts            rewrite both blocks in place
//   node scripts/gen-template-seed.ts --check    exit 1 when seed.sql is out of date (nothing written)
//
// Uses the same loader as `npm run templates:load` (resolveTemplate), so each template's report layout and
// category → field map are resolved, its asset files are embedded and it is validated exactly as on a hosted project.
// Blocks: "-- BEGIN GENERATED CATEGORIES" … "-- END GENERATED CATEGORIES" and the same for TEMPLATES, ASSIST LIMITS
// (config/assist-limits.yaml → public.load_assist_limits) and AGREEMENTS (config/agreements/*.yaml →
// public.load_fe_agreement_template, same resolver as `npm run agreements:load`). Also writes the edge function's generated input caps
// (supabase/functions/_shared/assist/limits-config.ts) from the same YAML; --check covers both files.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  TEMPLATES_DIR, type TemplateYaml, readYaml, resolveTemplate, templateFiles, validateTemplate,
} from '../src/template-config.ts';
import { LIMITS_MODULE, readAssistLimits, renderLimitsModule } from '../src/assist-limits.ts';
import { agreementFiles, readAgreement } from '../src/agreement-config.ts';

const SEED = new URL('../../../supabase/seed.sql', import.meta.url).pathname;
const check = process.argv.includes('--check');

function dollarQuote(json: string): string {
  if (json.includes('$tpl$')) throw new Error('template JSON contains $tpl$');
  return `$tpl$${json}$tpl$`;
}

const categories = readYaml<Array<{ code: string }>>(`${TEMPLATES_DIR}_categories.yaml`);
const codes = new Set(categories.map((c) => c.code));
const categoriesSql = `select public.load_evidence_categories(${dollarQuote(JSON.stringify(categories))}::jsonb);`;

let failed = false;
const templateSql: string[] = [];
for (const file of templateFiles()) {
  const { config, errors: layoutErrors } = resolveTemplate(readYaml<TemplateYaml>(file), file, codes);
  const errors = [...validateTemplate(config, codes), ...layoutErrors];
  for (const e of errors) console.error(`${basename(file)}: ✖ ${e}`);
  if (errors.length) failed = true;
  templateSql.push(
    `select public.load_case_template(${dollarQuote(JSON.stringify(config))}::jsonb, 'config/templates/${basename(file)}', true);`,
  );
}
const agreementSql: string[] = [];
for (const file of agreementFiles()) {
  const a = readAgreement(file);
  for (const e of a.errors) console.error(`${basename(file)}: ✖ ${e}`);
  if (a.errors.length) failed = true;
  agreementSql.push(
    `select public.load_fe_agreement_template('${a.key}', ${a.version}, ${dollarQuote(JSON.stringify(a.stored))}::jsonb, true);`,
  );
}
const limits = readAssistLimits();
for (const e of limits.errors) console.error(`assist-limits.yaml: ✖ ${e}`);
if (!limits.config) failed = true;
if (failed) process.exit(1);
const limitsSql = `select public.load_assist_limits(${dollarQuote(JSON.stringify(limits.config))}::jsonb);`;
const moduleText = renderLimitsModule(limits.config!);
const moduleBefore = existsSync(LIMITS_MODULE) ? readFileSync(LIMITS_MODULE, 'utf8') : '';

function replaceBlock(text: string, name: string, body: string): string {
  const begin = new RegExp(`(-- BEGIN GENERATED ${name}[^\\n]*\\n)[\\s\\S]*?(-- END GENERATED ${name})`);
  if (!begin.test(text)) throw new Error(`seed.sql has no GENERATED ${name} block`);
  return text.replace(begin, (_m, head: string, tail: string) => `${head}${body}\n${tail}`);
}

const before = readFileSync(SEED, 'utf8');
let after = replaceBlock(before, 'CATEGORIES', categoriesSql);
after = replaceBlock(after, 'TEMPLATES', templateSql.join('\n'));
after = replaceBlock(after, 'ASSIST LIMITS', limitsSql);
after = replaceBlock(after, 'AGREEMENTS', agreementSql.join('\n'));

if (check) {
  if (after !== before) {
    console.error('supabase/seed.sql is out of date: run `node scripts/gen-template-seed.ts` in services/intake');
    process.exit(1);
  }
  if (moduleText !== moduleBefore) {
    console.error('supabase/functions/_shared/assist/limits-config.ts is out of date: run `node scripts/gen-template-seed.ts` in services/intake');
    process.exit(1);
  }
  console.log('supabase/seed.sql generated blocks and the assist limits module are up to date');
} else {
  if (after === before) console.log('supabase/seed.sql already up to date');
  else {
    writeFileSync(SEED, after);
    console.log(`supabase/seed.sql: rewrote categories (${categories.length}), templates (${templateSql.length}), assist limits and agreements (${agreementSql.length})`);
  }
  if (moduleText !== moduleBefore) {
    writeFileSync(LIMITS_MODULE, moduleText);
    console.log('supabase/functions/_shared/assist/limits-config.ts rewritten (redeploy report-assist)');
  }
}
