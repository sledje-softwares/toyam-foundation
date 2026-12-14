/**
 * D85: the details form of the joining agreement, pre-filled from the device OCR of the accepted card photos by simple
 * rules (D25: rules first, no model), each value with its source, and the checks run before confirm_fe_details.
 * Pure, unit-tested. docs/22-fe-agreement.md "Why the design looks like this" (rules first, rule 7 amended narrowly).
 *
 * Rule 7: no field ever holds a full Aadhaar number. A pre-filled value with a 12-digit run is dropped, and the form
 * refuses one (the database refuses it too: full_aadhaar_refused).
 */
import { findNumbers } from "@shared/report/aadhaar.ts";
import type { CardKind } from "./status";

export const DETAIL_KEYS = ["full_name", "father_or_spouse_name", "address", "dob", "pan_no", "aadhaar_last4", "start_date"] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];
export type Details = Record<DetailKey, string>;

export const DETAIL_LABELS: Record<DetailKey, string> = {
  full_name: "Name as on Aadhaar",
  father_or_spouse_name: "Father’s or spouse’s name",
  address: "Address",
  dob: "Date of birth",
  pan_no: "PAN",
  aadhaar_last4: "Aadhaar, last 4 digits",
  start_date: "Start date",
};

export type Prefilled = Record<DetailKey, { value: string; source: CardKind | null }>;

export const SOURCE_TEXT: Record<CardKind, string> = {
  aadhaar_front: "Read from Aadhaar front",
  aadhaar_back: "Read from Aadhaar back",
  pan: "Read from PAN card",
};

// ---------------------------------------------------------------------------------------------
// Rule 7 guard (mirrors private.fe_has_aadhaar_run in the migration)

const OTHER_DIGITS: Record<string, string> = {};
"०१२३४५६७८९".split("").forEach((c, i) => (OTHER_DIGITS[c] = String(i)));
"０１２３４５６７８９".split("").forEach((c, i) => (OTHER_DIGITS[c] = String(i)));
const asciiDigits = (s: string) => s.replace(/[०-९０-９]/g, (c) => OTHER_DIGITS[c] ?? c);

/** True when the text holds 12 digits in a row, or 4 + 4 + 4 digits with separators (any script). */
export function hasFullAadhaar(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = asciiDigits(text);
  return /[0-9]{12}/.test(t) || /[0-9]{4}[\s./_-]+[0-9]{4}[\s./_-]+[0-9]{4}/.test(t);
}

export const FULL_AADHAAR_MESSAGE = "A full Aadhaar number is never stored. Enter only the last 4 digits.";

// ---------------------------------------------------------------------------------------------
// Rules

const lines = (t: string | null | undefined) =>
  (t ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

const PAN_RE = /[A-Z]{5}[0-9]{4}[A-Z]/;
const TO_LETTER: Record<string, string> = { "0": "O", "1": "I", "5": "S", "8": "B", "2": "Z" };
const TO_DIGIT: Record<string, string> = { O: "0", D: "0", Q: "0", I: "1", L: "1", S: "5", B: "8", Z: "2" };

/** PAN from card text: an exact `ABCDE1234F` first, else one 10-character run after fixing O/0, I/1, S/5, B/8. */
export function findPan(text: string | null | undefined): string | null {
  for (const l of lines(text)) {
    const m = PAN_RE.exec(l.toUpperCase().replace(/\s+/g, ""));
    if (m) return m[0];
  }
  for (const l of lines(text)) {
    const s = l.toUpperCase().replace(/[^A-Z0-9]/g, "");
    for (let i = 0; i + 10 <= s.length; i++) {
      const w = s.slice(i, i + 10).split("");
      const fixed = w.map((c, k) => (k < 5 || k === 9 ? (TO_LETTER[c] ?? c) : (TO_DIGIT[c] ?? c))).join("");
      if (PAN_RE.test(fixed) && fixed !== s.slice(i, i + 10) && /[0-9]/.test(s.slice(i + 5, i + 9))) return fixed;
    }
  }
  return null;
}

/** Last 4 digits of the first Aadhaar-like number in the text (never the number itself). */
export function findAadhaarLast4(text: string | null | undefined): string | null {
  for (const l of lines(text)) {
    const hit = findNumbers(l)[0];
    if (hit && /^[0-9]{4}$/.test(hit.last4)) return hit.last4;
  }
  return null;
}

const DOB_LABEL = /(D\.?\s?O\.?\s?B|date of birth|birth|जन्म)/i;
const DATE_RE = /(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{4})/;

function isoDate(d: number, m: number, y: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Date of birth (yyyy-mm-dd): a date on a line labelled DOB / date of birth / जन्म, else the first dd/mm/yyyy. */
export function findDob(text: string | null | undefined): string | null {
  const ls = lines(text);
  const pick = (l: string) => {
    const m = DATE_RE.exec(l);
    return m ? isoDate(Number(m[1]), Number(m[2]), Number(m[3])) : null;
  };
  for (const l of ls) if (DOB_LABEL.test(l)) {
    const d = pick(l);
    if (d) return d;
  }
  for (const l of ls) {
    const d = pick(l);
    if (d) return d;
  }
  return null;
}

const NOT_A_NAME =
  /government|govt|india|income|tax|department|permanent|account|number|card|aadha+r|unique|authority|dob|birth|male|female|year|address|signature|father|name|vid|issue|enrol/i;

/** A line that reads like a person's name in Latin letters: 2–5 words of letters, no card words. */
export function looksLikeName(l: string): boolean {
  if (!/^[A-Za-z][A-Za-z .']{1,58}[A-Za-z.]$/.test(l)) return false;
  const words = l.split(/\s+/).filter((w) => w.replace(/[.']/g, "").length > 0);
  return words.length >= 2 && words.length <= 5 && !NOT_A_NAME.test(l);
}

/** "RAVI KUMAR" / "ravi kumar" → "Ravi Kumar" (initials kept). */
export function titleCaseName(s: string): string {
  return s
    .toLowerCase()
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

/** Name on the Aadhaar front: the nearest name-like line above the date-of-birth line (else the first one). */
export function findAadhaarName(text: string | null | undefined): string | null {
  const ls = lines(text);
  const dobAt = ls.findIndex((l) => DOB_LABEL.test(l) && DATE_RE.test(l));
  if (dobAt > 0) {
    for (let i = dobAt - 1; i >= 0 && i >= dobAt - 3; i--) if (looksLikeName(ls[i])) return titleCaseName(ls[i]);
  }
  const first = ls.find(looksLikeName);
  return first ? titleCaseName(first) : null;
}

/** Name and father's name on a PAN card: lines after "Name" / "Father's Name" labels, else the first two name-like lines. */
export function findPanNames(text: string | null | undefined): { name: string | null; father: string | null } {
  const ls = lines(text);
  let name: string | null = null;
  let father: string | null = null;
  ls.forEach((l, i) => {
    const next = ls[i + 1];
    if (!next || !looksLikeName(next)) return;
    if (/father/i.test(l) && !father) father = titleCaseName(next);
    else if (/(^|\/|\s)name\b/i.test(l) && !/father/i.test(l) && !name) name = titleCaseName(next);
  });
  if (!name || !father) {
    const named = ls.filter(looksLikeName).map(titleCaseName);
    if (!name && named[0]) name = named[0];
    if (!father && named[1] && named[1] !== name) father = named[1];
  }
  return { name, father };
}

const CARE_OF = /\b(S\/O|D\/O|W\/O|C\/O|S\/0|D\/0|W\/0|C\/0)\s*:?\s*([A-Za-z][A-Za-z .']{1,60}?)\s*(,|$)/i;

/** Address on the Aadhaar back: from the "Address" label to the line with the 6-digit PIN code. */
export function findAddress(text: string | null | undefined): { address: string | null; careOf: string | null } {
  const ls = lines(text);
  const start = ls.findIndex((l) => /^(address|पता)\b|\baddress\s*:/i.test(l));
  if (start < 0) return { address: null, careOf: null };
  const out: string[] = [];
  const first = ls[start].replace(/^.*?(address|पता)\s*:?\s*/i, "");
  if (first) out.push(first);
  for (let i = start + 1; i < ls.length && out.length < 8; i++) {
    if (/^(vid|www|help|1947|uidai)/i.test(ls[i]) || hasFullAadhaar(ls[i])) break;
    out.push(ls[i]);
    if (/\b[1-9][0-9]{5}\b/.test(ls[i])) break;
  }
  const address = out.join("\n").replace(/,\s*$/, "").trim();
  const m = CARE_OF.exec(address);
  return {
    address: address.length >= 5 && !hasFullAadhaar(address) ? address.slice(0, 500) : null,
    careOf: m && looksLikeName(m[2].trim()) ? titleCaseName(m[2].trim()) : null,
  };
}

export type CardText = Partial<Record<CardKind, string | null>>;

const EMPTY: Prefilled = Object.fromEntries(DETAIL_KEYS.map((k) => [k, { value: "", source: null }])) as Prefilled;

/**
 * The form's starting values from the cards' OCR text: PAN from the PAN card; last 4 digits from the Aadhaar (front,
 * else back); DOB from the Aadhaar front, else the PAN card; the name from the Aadhaar front, else the PAN card;
 * father / spouse from the PAN card, else the Aadhaar's S/O, D/O, W/O, C/O; the address from the Aadhaar back.
 * Start date stays empty (typed). A value with a full Aadhaar number in it is never pre-filled.
 */
export function prefillFromOcr(text: CardText): Prefilled {
  const out: Prefilled = structuredClone(EMPTY);
  const set = (k: DetailKey, value: string | null, source: CardKind) => {
    if (!value || out[k].value || hasFullAadhaar(value)) return;
    out[k] = { value, source };
  };
  set("pan_no", findPan(text.pan), "pan");
  set("aadhaar_last4", findAadhaarLast4(text.aadhaar_front), "aadhaar_front");
  set("aadhaar_last4", findAadhaarLast4(text.aadhaar_back), "aadhaar_back");
  set("dob", findDob(text.aadhaar_front), "aadhaar_front");
  set("dob", findDob(text.pan), "pan");
  set("full_name", findAadhaarName(text.aadhaar_front), "aadhaar_front");
  const pan = findPanNames(text.pan);
  set("full_name", pan.name, "pan");
  set("father_or_spouse_name", pan.father, "pan");
  const back = findAddress(text.aadhaar_back);
  set("father_or_spouse_name", back.careOf, "aadhaar_back");
  set("address", back.address, "aadhaar_back");
  return out;
}

/** The form's values from the current confirmed details row (all "confirmed", no card source). */
export function detailsFromRow(row: Partial<Record<DetailKey, string | null>>): Details {
  return Object.fromEntries(DETAIL_KEYS.map((k) => [k, row[k] ?? ""])) as Details;
}

// ---------------------------------------------------------------------------------------------
// Checks before confirm_fe_details (the database checks the same; these give field-level messages)

function plausibleDate(iso: string, min: string, max: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  return isoDate(d, m, y) === iso && iso >= min && iso <= max;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Field errors (empty = ready to confirm). `now` for the date limits (tests). */
export function validateDetails(v: Details, now: Date = new Date()): Partial<Record<DetailKey, string>> {
  const e: Partial<Record<DetailKey, string>> = {};
  for (const k of DETAIL_KEYS) if (hasFullAadhaar(v[k])) e[k] = FULL_AADHAAR_MESSAGE;
  const name = v.full_name.trim();
  if (!e.full_name && (name.length < 2 || name.length > 120)) e.full_name = "Enter the name as printed on the Aadhaar (2 to 120 characters).";
  const fsn = v.father_or_spouse_name.trim();
  if (!e.father_or_spouse_name && fsn && (fsn.length < 2 || fsn.length > 120)) e.father_or_spouse_name = "Enter 2 to 120 characters, or leave it empty.";
  const addr = v.address.trim();
  if (!e.address && (addr.length < 5 || addr.length > 500)) e.address = "Enter the address (5 to 500 characters).";
  const fourteen = new Date(now);
  fourteen.setUTCFullYear(now.getUTCFullYear() - 14);
  if (!e.dob && !plausibleDate(v.dob, "1920-01-01", isoDay(fourteen))) e.dob = "Enter the date of birth as on the card (dd/mm/yyyy).";
  if (!e.pan_no && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v.pan_no.trim().toUpperCase())) e.pan_no = "Enter the PAN as 5 letters, 4 digits, 1 letter (ABCDE1234F).";
  if (!e.aadhaar_last4 && !/^[0-9]{4}$/.test(v.aadhaar_last4.trim())) e.aadhaar_last4 = "Enter the last 4 digits of the Aadhaar number.";
  const later = new Date(now);
  later.setUTCFullYear(now.getUTCFullYear() + 1);
  if (!e.start_date && v.start_date && !plausibleDate(v.start_date, "2000-01-01", isoDay(later))) e.start_date = "Enter a start date within the next year, or leave it empty.";
  return e;
}

/** What is sent to confirm_fe_details (trimmed; PAN upper case; empty optional values left out). */
export function detailsPayload(v: Details): Record<string, string> {
  const out: Record<string, string> = {
    full_name: v.full_name.trim().replace(/\s+/g, " "),
    address: v.address.replace(/\r/g, "").trim(),
    dob: v.dob.trim(),
    pan_no: v.pan_no.trim().toUpperCase(),
    aadhaar_last4: v.aadhaar_last4.trim(),
  };
  if (v.father_or_spouse_name.trim()) out.father_or_spouse_name = v.father_or_spouse_name.trim().replace(/\s+/g, " ");
  if (v.start_date.trim()) out.start_date = v.start_date.trim();
  return out;
}

/** True when the form says the same as the current confirmed row (then no new confirmation is written). */
export function sameDetails(a: Details, b: Details): boolean {
  const pa = detailsPayload(a);
  const pb = detailsPayload(b);
  const keys = new Set([...Object.keys(pa), ...Object.keys(pb)]);
  return [...keys].every((k) => (pa[k] ?? "") === (pb[k] ?? ""));
}
