import { describe, expect, it } from 'vitest';
import {
  answerError, awaitingChips, awaitingCount, casePayment, caseMoneyFacts, formatInr, inrSpoken, methodLabel, noteProblem,
  paymentDetail, paymentRow, paymentsMenuLabel, proofKind, receivedConfirm, sortPayments, statusView, toPaise,
  DISPUTED_TITLE, NO_SIGNAL_ERROR, VOID_TITLE, type FieldPayment,
} from './payments';

const pay = (o: Partial<FieldPayment> = {}): FieldPayment => ({
  payment_id: 'p1', case_id: 'c1', case_ref: 'INV-2026-000004', insured_name: 'Ramesh Kumar', amount_paise: 250_000,
  paid_on: '2026-12-12', method: 'upi', transaction_ref: '412345678901', status: 'awaiting_fe', has_proof: true,
  proof_path: 'fe/u1/p1/proof.jpg', note: null, created_at: '2026-12-12T10:00:00Z', fee_paise: 500_000, case_paid_paise: 250_000,
  ...o,
});

describe('formatInr (₹, Indian grouping, from paise)', () => {
  it('drops .00 on whole rupees, keeps two digits otherwise', () => {
    expect(formatInr(250_000)).toBe('₹2,500');
    expect(formatInr(250_050)).toBe('₹2,500.50');
    expect(formatInr(250_005)).toBe('₹2,500.05');
    expect(formatInr(12_345_600)).toBe('₹1,23,456');
    expect(formatInr(1_000_000_000)).toBe('₹1,00,00,000');
    expect(formatInr(0)).toBe('₹0');
    expect(formatInr(99)).toBe('₹0.99');
    expect(formatInr(-5_000)).toBe('-₹50');
  });
  it('empty for anything that is not whole paise', () => {
    expect(formatInr(null)).toBe('');
    expect(formatInr(undefined)).toBe('');
    expect(formatInr(1.5)).toBe('');
    expect(formatInr(Number.NaN)).toBe('');
  });
  it('spoken form for screen readers', () => {
    expect(inrSpoken(250_000)).toBe('2,500 rupees');
    expect(inrSpoken(250_050)).toBe('2,500 rupees 50 paise');
  });
  it('toPaise accepts numbers and digit strings only', () => {
    expect(toPaise(250_000)).toBe(250_000);
    expect(toPaise('250000')).toBe(250_000);
    expect(toPaise('2,500')).toBeNull();
    expect(toPaise(null)).toBeNull();
    expect(toPaise(1.5)).toBeNull();
  });
});

describe('labels', () => {
  it('method and status', () => {
    expect(methodLabel('upi')).toBe('UPI');
    expect(methodLabel('bank_transfer')).toBe('Bank transfer');
    expect(methodLabel('unknown')).toBe('unknown');
    expect(methodLabel(null)).toBe('');
    expect(statusView('awaiting_fe')).toEqual({ label: 'Please check', tone: 'needs' });
    expect(statusView('confirmed')).toEqual({ label: 'Received', tone: 'done' });
    expect(statusView('disputed').tone).toBe('late');
    expect(statusView('void')).toEqual({ label: 'Cancelled', tone: 'info' });
  });
  it('menu label counts the payments to check', () => {
    expect(paymentsMenuLabel(0)).toBe('Payments');
    expect(paymentsMenuLabel(2)).toBe('Payments (2 to check)');
  });
});

describe('order', () => {
  it('awaiting first, then newest paid date, then newest recorded', () => {
    const list = [
      pay({ payment_id: 'old-ok', status: 'confirmed', paid_on: '2026-11-01' }),
      pay({ payment_id: 'new-ok', status: 'confirmed', paid_on: '2026-12-15' }),
      pay({ payment_id: 'wait-old', status: 'awaiting_fe', paid_on: '2026-12-01' }),
      pay({ payment_id: 'void', status: 'void', paid_on: '2026-12-15', created_at: '2026-12-15T12:00:00Z' }),
      pay({ payment_id: 'wait-new', status: 'awaiting_fe', paid_on: '2026-12-10' }),
    ];
    expect(sortPayments(list).map((p) => p.payment_id)).toEqual(['wait-new', 'wait-old', 'void', 'new-ok', 'old-ok']);
    expect(awaitingCount(list)).toBe(2);
    expect(awaitingCount(null)).toBe(0);
  });
});

describe('case-card chips', () => {
  it('one awaiting payment: amount and its id; several: a count and the list', () => {
    const chips = awaitingChips([
      pay({ payment_id: 'a', case_id: 'c1' }),
      pay({ payment_id: 'b', case_id: 'c2', amount_paise: 100_000 }),
      pay({ payment_id: 'c', case_id: 'c2', amount_paise: 50_000 }),
      pay({ payment_id: 'd', case_id: 'c3', status: 'confirmed' }),
    ]);
    expect(chips.c1).toMatchObject({ text: 'Payment ₹2,500 — check', paymentId: 'a' });
    expect(chips.c2).toMatchObject({ text: '2 payments — check', paymentId: null });
    expect(chips.c3).toBeUndefined();
    expect(awaitingChips(null)).toEqual({});
  });
});

describe('list row', () => {
  it('case ref, amount, date · method, transaction id, status', () => {
    const r = paymentRow(pay());
    expect(r).toMatchObject({ caseRef: 'INV-2026-000004', amount: '₹2,500', line: '12/12/2026 · UPI', txn: 'Txn 412345678901' });
    expect(r.status.label).toBe('Please check');
    expect(r.a11y).toContain('2,500 rupees');
  });
  it('cash without a reference has no transaction line', () => {
    expect(paymentRow(pay({ method: 'cash', transaction_ref: null })).txn).toBeNull();
  });
});

describe('detail', () => {
  it('awaiting: can answer, no outcome, case money with what is still to come', () => {
    const d = paymentDetail(pay());
    expect(d.canAnswer).toBe(true);
    expect(d.outcome).toBeNull();
    expect(d.caseLine).toBe('INV-2026-000004 · Ramesh Kumar');
    expect(d.facts.map((f) => f.label)).toEqual(['Paid on', 'Method', 'Transaction ID']);
    expect(d.caseMoney).toEqual([
      { label: 'Agreed fee', value: '₹5,000' }, { label: 'Sent so far', value: '₹2,500' }, { label: 'Still to come', value: '₹2,500' },
    ]);
    expect(d.proof).toBe('image');
  });
  it('office note shown when present', () => {
    expect(paymentDetail(pay({ note: ' Advance for the spot visit ' })).facts.at(-1)).toEqual({ label: 'Note from the office', value: 'Advance for the spot visit' });
  });
  it('confirmed / disputed / void outcomes', () => {
    expect(paymentDetail(pay({ status: 'confirmed' })).outcome).toMatchObject({ tone: 'done', title: 'Received' });
    expect(paymentDetail(pay({ status: 'disputed' })).outcome).toMatchObject({ tone: 'late', title: DISPUTED_TITLE });
    const v = paymentDetail(pay({ status: 'void', void_reason: 'Wrong case, paid again' }));
    expect(v.outcome).toEqual({ tone: 'info', title: VOID_TITLE, body: 'Wrong case, paid again' });
    expect(v.canAnswer).toBe(false);
  });
  it('no fee: only what was sent', () => {
    expect(caseMoneyFacts(null, 250_000)).toEqual([{ label: 'Sent so far', value: '₹2,500' }]);
    expect(caseMoneyFacts(250_000, 250_000).map((f) => f.label)).toEqual(['Agreed fee', 'Sent so far']);
  });
  it('proof kind from the path; none without a proof', () => {
    expect(proofKind('fe/u/p/receipt.PDF')).toBe('pdf');
    expect(proofKind('fe/u/p/shot.png')).toBe('image');
    expect(proofKind(null)).toBeNull();
    expect(paymentDetail(pay({ has_proof: false, proof_path: null, method: 'cash' })).proof).toBeNull();
  });
});

describe('case info row', () => {
  it('null without payment or fee', () => {
    expect(casePayment('c1', [], [])).toBeNull();
    expect(casePayment('c1', null, null)).toBeNull();
  });
  it('fee only: not paid yet, nothing to open', () => {
    expect(casePayment('c1', [], [{ case_id: 'c1', amount_paise: 500_000 }])).toEqual({ text: 'Agreed fee ₹5,000 · not paid yet', chip: null, paymentId: null });
  });
  it('opens the awaiting payment first, else the newest', () => {
    const list = [
      pay({ payment_id: 'ok', status: 'confirmed', paid_on: '2026-12-15' }),
      pay({ payment_id: 'wait', status: 'awaiting_fe', paid_on: '2026-12-01', case_paid_paise: 400_000 }),
      pay({ payment_id: 'other-case', case_id: 'c2' }),
    ];
    const v = casePayment('c1', list, [{ case_id: 'c1', amount_paise: 500_000 }]);
    expect(v).toEqual({ text: 'Agreed fee ₹5,000 · sent ₹4,000', chip: { label: 'Please check', tone: 'needs' }, paymentId: 'wait' });
    expect(casePayment('c1', [list[0]!], null)?.paymentId).toBe('ok');
  });
  it('payment without a fee row', () => {
    expect(casePayment('c1', [pay({ fee_paise: null })], [])?.text).toBe('Sent ₹2,500');
  });
});

describe('answering', () => {
  it('note 3–500 letters after trimming', () => {
    expect(noteProblem('  ab ')).not.toBeNull();
    expect(noteProblem('abc')).toBeNull();
    expect(noteProblem('x'.repeat(500))).toBeNull();
    expect(noteProblem('x'.repeat(501))).not.toBeNull();
  });
  it('maps HINT codes to plain messages', () => {
    expect(answerError({ code: '22023', hint: 'bad_status' })).toEqual({ message: 'This payment was already answered. Showing its latest status.', reload: true });
    expect(answerError({ code: 'P0002', hint: 'not_found' }).reload).toBe(true);
    expect(answerError({ code: '22023', hint: 'note_required' }).message).toMatch(/at least 3/);
    expect(answerError({ code: '42501', hint: 'not_field' }).message).toMatch(/Only the field operator/);
  });
  it('no code = never reached the server; session, busy server, unknown', () => {
    expect(answerError(null).message).toBe(NO_SIGNAL_ERROR);
    expect(answerError({ code: '', hint: null }).message).toBe(NO_SIGNAL_ERROR);
    expect(answerError({ code: 'PGRST301' }).message).toMatch(/sign in again/);
    expect(answerError({ code: '57014' }).message).toMatch(/did not answer/);
    expect(answerError({ code: 'XX000' }).message).toMatch(/could not be sent/);
  });
  it('received confirm names the amount; cash asks about cash in hand', () => {
    expect(receivedConfirm({ amount_paise: 250_000, method: 'upi' })).toMatchObject({ title: 'Did ₹2,500 reach you?', confirm: 'Yes, received' });
    expect(receivedConfirm({ amount_paise: 250_000, method: 'cash' }).body).toMatch(/cash in hand/);
  });
});
