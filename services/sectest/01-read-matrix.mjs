// Per-role read matrix over every public relation: row count and distinct case_ids seen.
import { jwt, rest, USERS, log, short } from './lib.mjs';
const rels = (process.env.RELS || `app_settings assignment_rule_members assignment_rules audit_log case_assignments case_entities case_field_values case_messages case_status_history case_template_category_fields case_template_checklists case_template_fields case_template_section_categories case_template_sections case_templates case_thread_reads cases checklist_template_items checklist_templates device_outbox_status device_tokens email_attachments emails entities evidence evidence_categories evidence_comments evidence_derivatives evidence_field_matches evidence_labels evidence_ocr field_devices field_suggestions insurers intake_extractions notifications parties processing_jobs profiles report_annexures report_approvals report_files report_sends reports submissions task_checklist_items task_holds tasks v_case_checklist v_case_dashboard v_evidence_processing v_field_evidence_labels v_report_progress`).split(/\s+/);
const roles = (process.env.ROLES || Object.keys(USERS).join(' ')).split(' ').concat(['anon']);
for (const role of roles) {
  const t = role === 'anon' ? null : await jwt(role);
  const out = [];
  for (const r of rels) {
    const res = await rest(t, 'GET', `${r}?select=*&limit=2000`, { headers: { Prefer: 'count=exact' } });
    if (res.status !== 200 && res.status !== 206) { out.push(`${r}=ERR${res.status}`); continue; }
    const n = res.json.length;
    if (!n) continue;
    const cases = new Set(res.json.map((x) => x.case_id ?? (r === 'cases' ? x.id : undefined)).filter(Boolean));
    out.push(`${r}=${n}${cases.size ? `[cases:${cases.size}]` : ''}`);
  }
  log(`\n== ${role}: ${out.join('  ')}`);
}
