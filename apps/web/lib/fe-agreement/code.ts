/**
 * D85 page code, agreement data and small PDF facts. Pure, unit-tested. docs/22-fe-agreement.md "Page code".
 *
 * The code is printed on every page ("Toyam · Agreement A-1A2B3C-v2-0f3e9a71 · page k of N"), so it must be known
 * before rendering: it is derived from the agreement's content instead of the PDF bytes. `A-<first 6 hex of the FE's
 * user id>-v<version>-<first 8 hex of SHA-256 of the canonical JSON of what the PDF shows>` (template key + version,
 * the FE, the version, every bound value except the code itself, and the SHA-256 of each annexure image as placed).
 * The same inputs always give the same code; any change of a value or of an image gives another.
 */
import type { ReportData, ReportImage } from "@shared/report/bind.ts";
import type { CardKind } from "./status";

/** First 6 hex of the user id, upper case ("a1b2c3d4-…" → "A1B2C3"). */
export function shortUserRef(userId: string): string {
  return userId.replace(/-/g, "").slice(0, 6).toUpperCase();
}

export function pageCode(userId: string, version: number, contentSha256: string): string {
  return `A-${shortUserRef(userId)}-v${version}-${contentSha256.slice(0, 8).toLowerCase()}`;
}

/** JSON with object keys sorted at every level (stable across engines). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

export type CodeInput = {
  template: { key: string; version: number };
  userId: string;
  version: number;
  /** Bound values, without agreement_ref. */
  values: Record<string, string>;
  /** SHA-256 of each annexure image as placed (masked bytes for the Aadhaar). */
  images: Partial<Record<CardKind, string>>;
};

/** The text hashed for the page code. */
export function codeHashInput(c: CodeInput): string {
  const values = { ...c.values };
  delete values.agreement_ref;
  return canonicalJson({ template: c.template, user: c.userId.toLowerCase(), version: c.version, values, images: c.images });
}

/** `XXXX XXXX 1234` */
export function maskedAadhaar(last4: string): string {
  return `XXXX XXXX ${last4}`;
}

// ---------------------------------------------------------------------------------------------
// The code read from a signed page by the phone's OCR → what the reviewer is told (advice only, never a block)

export type CodeCheck = "match" | "different" | "not_read";

const norm = (s: string) => s.toUpperCase().replace(/[\s·.:]/g, "").replace(/O/g, "0");

/**
 * "match" when the expected code is in the text read from the page, "different" when another agreement code is
 * there (A-xxxxxx-vN), "not_read" otherwise (nothing read, or OCR missed the small print).
 */
export function checkCode(read: string | null | undefined, expected: string): CodeCheck {
  if (!read || !read.trim()) return "not_read";
  const r = norm(read);
  if (r.includes(norm(expected))) return "match";
  return /A-?[0-9A-F]{6}-?V\d+/.test(r) ? "different" : "not_read";
}

export const CODE_CHECK_TEXT: Record<CodeCheck, string> = {
  match: "Code read, matches",
  different: "Different code",
  not_read: "Code not read",
};

// ---------------------------------------------------------------------------------------------
// PDF facts

/** Number of pages of a PDF written by pdfmake / pdfkit (the page tree's /Count; else /Type /Page objects). */
export function countPdfPages(pdf: Uint8Array): number {
  let s = "";
  // latin1 decode in chunks (no TextDecoder("latin1") assumption for every engine)
  for (let i = 0; i < pdf.length; i += 65536) s += String.fromCharCode(...pdf.subarray(i, i + 65536));
  const m = /\/Type\s*\/Pages[\s\S]{0,300}?\/Count\s+(\d+)/.exec(s) ?? /\/Count\s+(\d+)[\s\S]{0,300}?\/Type\s*\/Pages/.exec(s);
  if (m) return Number(m[1]);
  return (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
}

export const isPdfBytes = (b: Uint8Array) => b.length > 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d;

// ---------------------------------------------------------------------------------------------
// Template + values → ReportData for the report writers

/** What public.fe_agreement_templates.layout holds (services/intake/src/agreement-config.ts). */
export type StoredTemplate = {
  name: string;
  draft: boolean;
  fields: { key: string; label: string; type?: string }[];
  photos: { key: CardKind; title: string }[];
  layout: Record<string, unknown>;
};

export function isStoredTemplate(v: unknown): v is StoredTemplate {
  const o = v as StoredTemplate | null;
  return !!o && typeof o === "object" && Array.isArray(o.fields) && Array.isArray(o.photos) && !!o.layout && typeof o.layout === "object";
}

/** Values the template binds, from the confirmed details, the FE's mobile and the agreement facts. */
export function agreementValues(input: {
  details: { full_name: string; father_or_spouse_name: string | null; address: string; dob: string; pan_no: string; aadhaar_last4: string; start_date: string | null };
  mobile: string | null;
  agreementDate: string;
  place?: string | null;
}): Record<string, string> {
  const d = input.details;
  return {
    full_name: d.full_name,
    father_or_spouse_name: d.father_or_spouse_name ?? "",
    address: d.address,
    dob: d.dob,
    pan_no: d.pan_no,
    aadhaar_masked: maskedAadhaar(d.aadhaar_last4),
    mobile: input.mobile ?? "",
    start_date: d.start_date ?? "",
    place: input.place ?? "",
    agreement_date: input.agreementDate,
  };
}

/** ReportData for the writers: every template field (empty → null), the code, and one photo per annexure section. */
export function agreementReportData(t: StoredTemplate, values: Record<string, string>, code: string, images: Partial<Record<CardKind, ReportImage>>): ReportData {
  const fields: ReportData["fields"] = {};
  const all: Record<string, string> = { ...values, agreement_ref: code };
  for (const f of t.fields) fields[f.key] = { type: f.type ?? "text", label: f.label, value: all[f.key] ? all[f.key] : null };
  const photos: NonNullable<ReportData["photos"]> = {};
  for (const p of t.photos) {
    const img = images[p.key];
    photos[p.key] = img ? [{ caption: p.title, image: img }] : [];
  }
  return { case: { case_ref: code }, fields, photos };
}
