// Confirm sheet rules (src/ui/Confirm.tsx). Pure.

export type ConfirmTone = 'default' | 'warning' | 'danger';

export interface ConfirmReason {
  /** label above the input, e.g. "Reason" */
  label: string;
  placeholder?: string;
  /** default true: Confirm stays disabled until enough text is typed */
  required?: boolean;
  /** default 3 when required */
  minLength?: number;
  /** default 300 */
  maxLength?: number;
}

/** Whether Confirm may be pressed with this reason text. */
export function canConfirm(reason: ConfirmReason | undefined, text: string): boolean {
  if (!reason) return true;
  if (reason.required === false) return true;
  return text.trim().length >= (reason.minLength ?? 3);
}

/** Hint under the reason input while Confirm is disabled; null when fine. */
export function reasonHint(reason: ConfirmReason | undefined, text: string): string | null {
  if (!reason || canConfirm(reason, text)) return null;
  const min = reason.minLength ?? 3;
  return text.trim().length === 0 ? 'Please write a reason.' : `Please write at least ${min} characters.`;
}
