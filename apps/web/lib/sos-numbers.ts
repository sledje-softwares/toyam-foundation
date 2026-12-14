// D90 decision 11: the (up to) two numbers the FE phone sends the SOS SMS to. Pure logic for the "SOS SMS numbers"
// section of /sos: parse sos_sms_numbers(), check the admin's two rows before set_sos_sms_numbers(), show numbers.
// Server rules (migration 20261214200000_sos_sms_numbers.sql): admin only; 0-2 items; numbers normalised with
// private.phone_e164 (mirrored by normalisePhone below); each number once; label <= 60 characters.

export const SOS_NUMBERS_EXPLAIN = "An SOS that cannot reach the server is sent by SMS to these numbers. Phones with Toyam Alert ring at once.";
export const SOS_NUMBER_SLOTS = [1, 2] as const;
export const SOS_LABEL_MAX = 60;

export type SosSmsNumber = { slot: number; e164: string; label: string | null };

/** One row of the admin form as typed. */
export type NumberRowInput = { number: string; label: string };

export type NumbersCheck =
  | { ok: true; items: SosSmsNumber[] }
  | { ok: false; fieldErrors: Record<string, string> };

/**
 * E.164 of a phone number, or null. Same rules as private.phone_e164() / normaliseIndianPhone(): spaces, dashes,
 * dots and brackets removed; "+…" / "00…" international; 10 digits (optionally after a leading 0) or 91 + 10 digits
 * are Indian (+91).
 */
export function normalisePhone(phone: string | null | undefined): string | null {
  if (typeof phone !== "string") return null;
  const s = phone.replace(/[\s().-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  if (/^00[1-9]\d{7,14}$/.test(s)) return `+${s.slice(2)}`;
  if (/^0[1-9]\d{9}$/.test(s)) return `+91${s.slice(1)}`;
  if (/^[1-9]\d{9}$/.test(s)) return `+91${s}`;
  if (/^91[1-9]\d{9}$/.test(s)) return `+${s}`;
  return null;
}

/** "+91 99999 00011" for Indian numbers; other numbers as stored. */
export function formatPhone(e164: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(e164);
  return m ? `+91 ${m[1]} ${m[2]}` : e164;
}

/** Rows of sos_sms_numbers() / set_sos_sms_numbers(), slot order; unreadable rows dropped. */
export function parseSmsNumbers(data: unknown): SosSmsNumber[] {
  if (!Array.isArray(data)) return [];
  const out: SosSmsNumber[] = [];
  for (const r of data) {
    if (!r || typeof r !== "object") continue;
    const row = r as Record<string, unknown>;
    const slot = Number(row.slot);
    if (!(slot === 1 || slot === 2) || typeof row.e164 !== "string" || !row.e164) continue;
    if (out.some((x) => x.slot === slot)) continue;
    const label = typeof row.label === "string" && row.label.trim() ? row.label.trim() : null;
    out.push({ slot, e164: row.e164, label });
  }
  return out.sort((a, b) => a.slot - b.slot);
}

/** The two form rows filled from the saved numbers (empty rows for empty slots). */
export function formRows(saved: SosSmsNumber[]): NumberRowInput[] {
  return SOS_NUMBER_SLOTS.map((slot) => {
    const n = saved.find((x) => x.slot === slot);
    return { number: n ? formatPhone(n.e164) : "", label: n?.label ?? "" };
  });
}

/** Form field names of a slot. */
export const numberField = (slot: number) => `number_${slot}`;
export const labelField = (slot: number) => `label_${slot}`;

export function cleanLabel(v: string): string {
  return v.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
}

/**
 * Checks the admin's rows (slot = position, 1 and 2). A row with no number is left out (so both empty clears the
 * numbers); a label without a number is an error. Errors keyed by the form field names.
 */
export function checkNumberRows(rows: NumberRowInput[]): NumbersCheck {
  const fieldErrors: Record<string, string> = {};
  const items: SosSmsNumber[] = [];
  rows.slice(0, SOS_NUMBER_SLOTS.length).forEach((row, i) => {
    const slot = i + 1;
    const raw = row.number.trim();
    const label = cleanLabel(row.label);
    if (label.length > SOS_LABEL_MAX) fieldErrors[labelField(slot)] = `Use at most ${SOS_LABEL_MAX} characters.`;
    if (!raw) {
      if (label) fieldErrors[numberField(slot)] = "Enter the number, or clear the label.";
      return;
    }
    const e164 = normalisePhone(raw);
    if (!e164) {
      fieldErrors[numberField(slot)] = "Enter a 10-digit mobile number, or + country code and number.";
      return;
    }
    if (items.some((x) => x.e164 === e164)) {
      fieldErrors[numberField(slot)] = "This is the same number as number 1.";
      return;
    }
    items.push({ slot, e164, label: label || null });
  });
  return Object.keys(fieldErrors).length ? { ok: false, fieldErrors } : { ok: true, items };
}

/** Rows as read from the form data of the admin form. */
export function rowsFromForm(get: (name: string) => unknown): NumberRowInput[] {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  return SOS_NUMBER_SLOTS.map((slot) => ({ number: text(get(numberField(slot))), label: text(get(labelField(slot))) }));
}

/** set_sos_sms_numbers() argument. */
export function toRpcNumbers(items: SosSmsNumber[]): { slot: number; e164: string; label: string | null }[] {
  return items.map((x) => ({ slot: x.slot, e164: x.e164, label: x.label }));
}

/** Toast after a save. */
export function savedMessage(items: SosSmsNumber[]): string {
  if (items.length === 0) return "SOS numbers cleared.";
  return items.length === 1 ? "SOS number saved." : "SOS numbers saved.";
}
