/**
 * Row shapes of the accounting views (docs/27-accounting.md "Database contract"), taken from the generated types.
 * Only the columns the pure logic reads are required, so tests can build small rows; pages pass the full view rows.
 * All amounts are paise; aggregate view columns are nullable in the generated types (read them with `?? 0`).
 */
import type { Database } from "@/lib/database.types";

type ViewRow<N extends keyof Database["public"]["Views"]> = Database["public"]["Views"][N]["Row"];

export type CaseMoneyView = ViewRow<"v_case_money">;
export type InsurerMoneyView = ViewRow<"v_insurer_money">;
export type FeMoneyView = ViewRow<"v_fe_money">;
export type ReceiptView = ViewRow<"v_insurer_receipts">;

export type CaseMoneyRow = Pick<CaseMoneyView, "case_id" | "case_ref" | "insurer_id" | "status" | "bill_paise" | "no_bill" | "fe_without_fee" | "disputed"> &
  Partial<Omit<CaseMoneyView, "case_id" | "case_ref" | "insurer_id" | "status" | "bill_paise" | "no_bill" | "fe_without_fee" | "disputed">>;

export type InsurerMoneyRow = Pick<InsurerMoneyView, "insurer_id" | "insurer_name" | "outstanding_paise" | "outstanding_90_plus_paise"> & Partial<InsurerMoneyView>;

export type FeMoneyRow = Pick<FeMoneyView, "fe_user_id" | "full_name" | "outstanding_paise" | "disputed_count"> & Partial<FeMoneyView>;

export type ReceiptRow = Pick<ReceiptView, "id" | "insurer_id" | "received_on" | "amount_paise" | "tds_paise" | "voided" | "unallocated_paise"> & Partial<ReceiptView>;

export type DisputedPaymentRow = {
  id: string;
  case_ref: string;
  fe_user_id: string;
  fe_name: string;
  amount_paise: number;
};
