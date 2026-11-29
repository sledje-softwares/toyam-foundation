// Extra data for the case-list cards: claim number and checklist progress per case, plus the operator's name.
// Two RLS-scoped reads for all cases at once (no per-case fetching). Null when offline.
import { supabase } from './supabase';
import type { CardExtras } from '../ui-logic/caseList';

/** `openTaskIds`: only checklist items of tasks still open are kept; the card then counts its own task's (caseList itemsForTask). */
export async function fetchCardExtras(openTaskIds: ReadonlySet<string> | null): Promise<Record<string, CardExtras> | null> {
  const [cases, items] = await Promise.all([
    supabase.from('cases').select('id, insurer_claim_no'),
    supabase.from('v_case_checklist').select('case_id, task_id, is_mandatory, status, evidence_count'),
  ]);
  if (cases.error) return null;
  const out: Record<string, CardExtras> = {};
  for (const c of cases.data ?? []) out[String(c.id)] = { claim_no: c.insurer_claim_no ? String(c.insurer_claim_no) : null, items: [] };
  if (!items.error) {
    for (const r of items.data ?? []) {
      if (openTaskIds && !openTaskIds.has(String(r.task_id))) continue;
      const e = out[String(r.case_id)];
      if (!e) continue;
      e.items.push({ done: r.status !== 'pending' || Number(r.evidence_count ?? 0) > 0, required: r.is_mandatory === true, task_id: String(r.task_id) });
    }
  }
  return out;
}

export async function fetchOwnName(): Promise<string | null> {
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) return null;
  const { data } = await supabase.from('profiles').select('full_name').eq('id', u.user.id).maybeSingle();
  return data?.full_name ? String(data.full_name) : null;
}
