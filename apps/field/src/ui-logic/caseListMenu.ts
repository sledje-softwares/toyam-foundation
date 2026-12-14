// Pure entries of the case list's header menu (⋮ on "My cases"). Same style as the thread's ⋮ menu.
// "My documents" (D85) once the joining agreement is signed. "Outbox" is always there (also when nothing is waiting: "Everything is sent ✓"); "Sign out" runs the
// unchanged D43 sign-out check (canSignOut: files still on the phone → dialog first).
import type { OutboxItem } from '../outbox/types';
import { outboxMenuLabel } from './offline';

export type CaseListMenuKey = 'outbox' | 'documents' | 'sign_out';

export interface CaseListMenuItem {
  key: CaseListMenuKey;
  label: string;
}

export const SIGN_OUT_LABEL = 'Sign out';

/** `documents`: D85 "My documents" once the joining agreement is signed (docs/22). */
export function caseListMenuItems(items: readonly OutboxItem[], o: { documents?: boolean } = {}): CaseListMenuItem[] {
  return [
    { key: 'outbox', label: outboxMenuLabel(items) ?? 'Outbox' },
    ...(o.documents ? [{ key: 'documents' as const, label: 'My documents' }] : []),
    { key: 'sign_out', label: SIGN_OUT_LABEL },
  ];
}
