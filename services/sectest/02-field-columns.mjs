// What a field operator sees, column by column, in relations reachable to field.
import { jwt, rest, log, short } from './lib.mjs';
const who = process.env.WHO || 'field1';
const t = await jwt(who);
for (const r of (process.env.RELS || 'cases v_case_dashboard v_evidence_processing processing_jobs case_field_values notifications v_field_evidence_labels evidence v_case_checklist task_checklist_items tasks parties profiles case_messages').split(' ')) {
  const res = await rest(t, 'GET', `${r}?select=*&limit=2`);
  log(`\n--- ${r} (${res.status})`, short(res.json, 1500));
}
