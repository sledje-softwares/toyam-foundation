/**
 * The `report-assist` crosscheck reply as the page may render it (SEC-P2W-1). The function is ours, but its findings
 * carry text from insurer mails, OCR and a model: anything that is not the documented shape is dropped here, on the
 * server, so a malformed finding can never crash the workspace (an object where React expects text) or carry markup
 * into an attribute. Strings are length-capped; codes are plain identifiers. Pure (tested in lib/crosscheck-reply.test.ts).
 */
import type { CrosscheckFinding } from "@/lib/report-workspace";

const STATUSES = new Set(["match", "mismatch", "unconfirmed", "acknowledged"]);
const SOURCES = new Set(["report", "intake", "ocr"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[a-z][a-z0-9_]{0,80}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;
const CODE = /^[a-z_]{2,40}$/;

export const MAX_FINDINGS = 200;
const MAX_VALUES = 20;
const MAX_TEXT = 2000;

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
const text = (v: unknown, max = MAX_TEXT) => (typeof v === "string" ? v.slice(0, max) : "");

function parseFinding(v: unknown): CrosscheckFinding | null {
  const f = obj(v);
  if (!f || typeof f.id !== "string" || !FINGERPRINT.test(f.id)) return null;
  if (typeof f.status !== "string" || !STATUSES.has(f.status)) return null;
  const fieldKeys = Array.isArray(f.field_keys) ? f.field_keys.filter((k): k is string => typeof k === "string" && KEY.test(k)).slice(0, 20) : [];
  if (!fieldKeys.length) return null;
  const values = (Array.isArray(f.values) ? f.values : []).slice(0, MAX_VALUES).flatMap((x) => {
    const r = obj(x);
    if (!r || typeof r.source !== "string" || !SOURCES.has(r.source) || typeof r.field_key !== "string" || !KEY.test(r.field_key)) return [];
    const out: CrosscheckFinding["values"][number] = {
      source: r.source as CrosscheckFinding["values"][number]["source"],
      field_key: r.field_key,
      value: text(r.value),
      normalised: text(r.normalised),
    };
    if (typeof r.evidence_id === "string" && UUID.test(r.evidence_id)) out.evidence_id = r.evidence_id;
    return [out];
  });
  return {
    id: f.id,
    group: text(f.group, 80),
    kind: text(f.kind, 80),
    field_keys: fieldKeys,
    status: f.status as CrosscheckFinding["status"],
    values,
    reason: text(f.reason, 500),
    decided_by: f.decided_by === "model" ? "model" : "rule",
  };
}

/** The findings of a 200 reply (malformed entries dropped, at most MAX_FINDINGS). */
export function parseFindings(v: unknown): CrosscheckFinding[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, MAX_FINDINGS).flatMap((x) => {
    const f = parseFinding(x);
    return f ? [f] : [];
  });
}

/** An error code from the reply, or the fallback (never free text from upstream). */
export function replyCode(v: unknown, fallback: string): string {
  return typeof v === "string" && CODE.test(v) ? v : fallback;
}

/** checked_at from the reply when it is a date, else now. */
export function replyCheckedAt(v: unknown, now = new Date()): string {
  return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : now.toISOString();
}
