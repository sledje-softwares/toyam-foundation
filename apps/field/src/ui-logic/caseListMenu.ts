// Pure entries of the case list's header menu (⋮ on "My cases"). Same style as the thread's ⋮ menu.
// "Payments" (D93) always, with the count of payments to check. "My documents" (D85) once the joining agreement is signed. "Outbox" is always there (also when nothing is waiting: "Everything is sent ✓"); "Sign out" runs the
// unchanged D43 sign-out check (canSignOut: files still on the phone → dialog first).
import type { OutboxItem } from '../outbox/types';
import { outboxMenuLabel } from './offline';
import { paymentsMenuLabel } from './payments';

export type CaseListMenuKey = 'outbox' | 'payments' | 'documents' | 'sign_out';

export interface CaseListMenuItem {
  key: CaseListMenuKey;
  label: string;
}

export const SIGN_OUT_LABEL = 'Sign out';

/**
 * `documents`: D85 "My documents" once the joining agreement is signed (docs/22). `paymentsToCheck`: D93 payments
 * waiting for the operator's answer ("Payments (1 to check)"; docs/27).
 */
export function caseListMenuItems(items: readonly OutboxItem[], o: { documents?: boolean; paymentsToCheck?: number } = {}): CaseListMenuItem[] {
  return [
    { key: 'outbox', label: outboxMenuLabel(items) ?? 'Outbox' },
    { key: 'payments', label: paymentsMenuLabel(o.paymentsToCheck ?? 0) },
    ...(o.documents ? [{ key: 'documents' as const, label: 'My documents' }] : []),
    { key: 'sign_out', label: SIGN_OUT_LABEL },
  ];
}
