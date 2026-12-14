// Load config/agreements into a Supabase project (D85, docs/22-fe-agreement.md "Agreement template").
//
//   node scripts/load-agreements.ts --dry-run          validate and print a summary
//   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/load-agreements.ts [--no-activate] [file.yaml …]
//
// Each file is validated (resolveAgreement: fields, annexure photos, layout against them, page code + signature line
// in the footer, seal asset), its asset files are embedded, and it is sent to public.load_fe_agreement_template()
// (service role only). The same key + version with the same content is a no-op; with other content the database
// refuses it (raise `version`). Without --no-activate the loaded version becomes the active one of its key.
import { basename } from 'node:path';
import { agreementFiles, readAgreement } from '../src/agreement-config.ts';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const activate = !args.includes('--no-activate');
const files = args.filter((a) => a.endsWith('.yaml'));
const targets = files.length ? files : agreementFiles();

let failed = false;
const loaded: Array<ReturnType<typeof readAgreement> & { file: string }> = [];
for (const file of targets) {
  const r = readAgreement(file);
  console.log(`${basename(file)}: ${r.key} v${r.version}${r.stored.draft ? ' (DRAFT text)' : ''} — ${r.stored.fields.length} fields, ${r.stored.photos.length} annexure photos`);
  for (const e of r.errors) console.log(`  ✖ ${e}`);
  if (r.errors.length) failed = true;
  loaded.push({ ...r, file });
}
if (failed) {
  console.error('Validation failed; nothing loaded.');
  process.exit(1);
}
if (dryRun) {
  console.log(`OK: ${loaded.length} agreement template(s) (dry run).`);
  process.exit(0);
}

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (service role: server-side use only).');
  process.exit(1);
}

for (const r of loaded) {
  const res = await fetch(`${url}/rest/v1/rpc/load_fe_agreement_template`, {
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_key: r.key, p_version: r.version, p_layout: r.stored, p_activate: activate }),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`${basename(r.file)}: load_fe_agreement_template ${res.status} ${text}`);
    process.exit(1);
  }
  console.log(`config/agreements/${basename(r.file)}: ${r.key} v${r.version} loaded${activate ? ' (active)' : ''}`);
}
