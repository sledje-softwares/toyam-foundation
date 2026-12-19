// D93 accounting, field side (docs/27 "Field app"): reads and the answer with the operator's own session (RLS; never a
// service-role key, rule 4). Thin adapter, untested here: the logic it feeds is in src/ui-logic/payments.ts.
// Online only (no outbox): a failed read gives null, a failed answer an AnswerError the screen shows.
import { supabase } from '../lib/supabase';
import { answerError, toPaise, type AnswerError, type FieldFee, type FieldPayment, type PaymentResponse, type PaymentStatus } from '../ui-logic/payments';

const COLUMNS =
  'payment_id, case_id, case_ref, insured_name, amount_paise, paid_on, method, transaction_ref, status, has_proof, proof_path, note, created_at, fee_paise, case_paid_paise';

/** Signed proof links live this long (s); the screen asks for a new one each time it opens a proof. */
export const PROOF_LINK_SECONDS = 300;

function normalise(r: Record<string, unknown>): FieldPayment | null {
  const amount = toPaise(r.amount_paise);
  if (typeof r.payment_id !== 'string' || typeof r.case_id !== 'string' || amount === null) return null;
  return {
    payment_id: r.payment_id,
    case_id: r.case_id,
    case_ref: typeof r.case_ref === 'string' ? r.case_ref : '',
    insured_name: typeof r.insured_name === 'string' ? r.insured_name : null,
    amount_paise: amount,
    paid_on: typeof r.paid_on === 'string' ? r.paid_on : '',
    method: typeof r.method === 'string' ? r.method : '',
    transaction_ref: typeof r.transaction_ref === 'string' ? r.transaction_ref : null,
    status: (typeof r.status === 'string' ? r.status : 'awaiting_fe') as PaymentStatus,
    has_proof: r.has_proof === true,
    proof_path: typeof r.proof_path === 'string' ? r.proof_path : null,
    note: typeof r.note === 'string' ? r.note : null,
    created_at: typeof r.created_at === 'string' ? r.created_at : '',
    fee_paise: toPaise(r.fee_paise),
    case_paid_paise: toPaise(r.case_paid_paise) ?? 0,
  };
}

/**
 * The operator's own payments (`v_field_payments`), optionally of one case. Void ones get their reason from the
 * operator's own `fe_payments` rows (the view has no `void_reason`). Null when anything fails (offline, or the
 * accounting migration is not on the server).
 */
export async function fetchPayments(caseId?: string): Promise<FieldPayment[] | null> {
  try {
    let q = supabase.from('v_field_payments').select(COLUMNS).order('paid_on', { ascending: false }).limit(500);
    if (caseId) q = q.eq('case_id', caseId);
    const { data, error } = await q;
    if (error || !data) return null;
    const list = (data as unknown as Record<string, unknown>[]).map(normalise).filter((p): p is FieldPayment => p !== null);
    const voided = list.filter((p) => p.status === 'void').map((p) => p.payment_id);
    if (voided.length > 0) {
      const v = await supabase.from('fe_payments').select('id, void_reason').in('id', voided);
      if (!v.error && v.data) {
        const why = new Map((v.data as { id: string; void_reason: string | null }[]).map((r) => [r.id, r.void_reason]));
        for (const p of list) if (why.has(p.payment_id)) p.void_reason = why.get(p.payment_id) ?? null;
      }
    }
    return list;
  } catch {
    return null;
  }
}

/** The operator's own agreed fees (`fe_fees`, RLS: own rows), optionally of one case. Null when the read fails. */
export async function fetchFees(caseId?: string): Promise<FieldFee[] | null> {
  try {
    let q = supabase.from('fe_fees').select('case_id, amount_paise').limit(500);
    if (caseId) q = q.eq('case_id', caseId);
    const { data, error } = await q;
    if (error || !data) return null;
    return (data as { case_id: unknown; amount_paise: unknown }[]).flatMap((r) => {
      const a = toPaise(r.amount_paise);
      return typeof r.case_id === 'string' && a !== null ? [{ case_id: r.case_id, amount_paise: a }] : [];
    });
  } catch {
    return null;
  }
}

/** Short-lived link to the proof file (Storage bucket `payment-proofs`; the operator reads only their own payment's path). */
export async function proofLink(path: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.storage.from('payment-proofs').createSignedUrl(path, PROOF_LINK_SECONDS);
    return error || !data?.signedUrl ? null : data.signedUrl;
  } catch {
    return null;
  }
}

export type AnswerResult = { ok: true; status: PaymentStatus } | { ok: false; error: AnswerError };

/** `respond_fe_payment`: received → confirmed; not received / wrong amount (note 3–500) → disputed. */
export async function respondToPayment(paymentId: string, response: PaymentResponse, note: string | null): Promise<AnswerResult> {
  try {
    const { data, error } = await supabase.rpc('respond_fe_payment', {
      p_payment_id: paymentId, p_response: response, p_note: note?.trim() || null,
    });
    if (error) return { ok: false, error: answerError(error) };
    return { ok: true, status: (typeof data === 'string' ? data : response === 'received' ? 'confirmed' : 'disputed') as PaymentStatus };
  } catch {
    return { ok: false, error: answerError(null) };
  }
}
