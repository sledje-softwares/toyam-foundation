"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { checkNumberRows, parseSmsNumbers, rowsFromForm, savedMessage, toRpcNumbers, type SosSmsNumber } from "@/lib/sos-numbers";
import { mapDbError } from "@/lib/validation/db-errors";

export type SosNumbersState = {
  error: string | null;
  fieldErrors: Record<string, string>;
  message?: string;
  saved?: SosSmsNumber[];
};

/**
 * D90 decision 11: public.set_sos_sms_numbers(p_numbers) replaces the (up to) two SOS SMS numbers. Admin only; the
 * database checks the role again, normalises the numbers and writes the audit row (SOS_SMS_NUMBERS_SET).
 */
export async function saveSosNumbersAction(_prev: SosNumbersState, formData: FormData): Promise<SosNumbersState> {
  await requireRole(["admin"]);
  const check = checkNumberRows(rowsFromForm((k) => formData.get(k)));
  if (!check.ok) return { error: "Check the highlighted fields.", fieldErrors: check.fieldErrors };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_sos_sms_numbers", { p_numbers: toRpcNumbers(check.items) });
  if (error) return { error: mapDbError(error).message, fieldErrors: {} };

  revalidatePath("/sos");
  const saved = parseSmsNumbers(data);
  return { error: null, fieldErrors: {}, message: savedMessage(saved), saved };
}
