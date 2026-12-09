// What the field app shows about a file it can see (D54): active labels (category, description, transcript and its
// English translation, D75) and
// the file's comments. Pure mapping of the two extra reads in cache/fetch.ts; tested in ui-logic/fileInfo.test.ts.
//
// Rule 4: only category code / name, source, description and transcript are read (from v_field_evidence_labels,
// D56 as amended 2026-11-28). Confidence, model, pipeline version and OCR are not in that view, so they cannot
// reach the screen.
import type { FileDetail, FileLabel, ServerComment, ServerFile } from './model';
import { INTENTION_VERDICTS, type IntentionVerdict } from './model';

/** One `evidence` row with its embedded labels (`labels:evidence_labels(...)`, category embedded as one row). */
export interface LabelRow {
  id: string;
  labels?: {
    is_active?: boolean | null;
    source?: string | null;
    description?: string | null;
    transcript?: string | null;
    transcript_en?: string | null;
    details?: unknown;
    intention_answered?: string | null;
    intention_note?: string | null;
    category?: { code?: string | null; name?: string | null } | { code?: string | null; name?: string | null }[] | null;
  }[] | null;
}

/**
 * One `v_field_evidence_labels` row (D56): field users read their files' active labels through this view, which
 * carries the description and transcript but leaves out confidence, model and OCR (rule 4); evidence_labels itself
 * is staff-only.
 */
export interface FieldLabelViewRow {
  evidence_id: string;
  source?: string | null;
  description?: string | null;
  transcript?: string | null;
  transcript_en?: string | null;
  /** D78: null or an array of {kind, value, label}; parsed tolerantly */
  details?: unknown;
  /** D84: the AI's answer to the task's intention (yes / partly / no / not_applicable) and its note */
  intention_answered?: string | null;
  intention_note?: string | null;
  category_code?: string | null;
  category_name?: string | null;
}

/** Groups view rows per file into the `LabelRow` shape `labelsByEvidence` reads (every view row is active). */
export function labelRowsFromView(rows: readonly FieldLabelViewRow[]): LabelRow[] {
  const by = new Map<string, NonNullable<LabelRow['labels']>>();
  for (const r of rows) {
    const k = String(r.evidence_id);
    const list = by.get(k) ?? [];
    list.push({ is_active: true, source: r.source ?? null, description: r.description ?? null, transcript: r.transcript ?? null, transcript_en: r.transcript_en ?? null, details: r.details ?? null, intention_answered: r.intention_answered ?? null, intention_note: r.intention_note ?? null, category: { code: r.category_code ?? null, name: r.category_name ?? null } });
    by.set(k, list);
  }
  return [...by].map(([id, labels]) => ({ id, labels }));
}

/** One `evidence_comments` row. */
export interface CommentRow {
  id: string;
  evidence_id: string;
  body: string | null;
  author_id: string | null;
  created_at: string;
  client_comment_id: string | null;
}

const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

/** Active labels per evidence id (inactive rows and rows without a category name are dropped). */
export function labelsByEvidence(rows: readonly LabelRow[]): Map<string, FileLabel[]> {
  const out = new Map<string, FileLabel[]>();
  for (const r of rows) {
    const list: FileLabel[] = [];
    for (const l of r.labels ?? []) {
      if (l.is_active === false) continue;
      const cat = one(l.category);
      const name = cat?.name?.trim();
      if (!name) continue;
      const d = l.description?.trim();
      const t = cleanTranscript(l.transcript);
      const dt = parseDetails(l.details);
      const te = t ? cleanTranscript(l.transcript_en) : null; // a translation only with its transcript (same row)
      const ia = INTENTION_VERDICTS.includes(l.intention_answered as IntentionVerdict) ? (l.intention_answered as IntentionVerdict) : null;
      const inote = ia ? l.intention_note?.trim() || null : null;
      list.push({
        code: cat?.code ?? null, name, source: String(l.source ?? ''), description: d ? d : null,
        ...(t ? { transcript: t } : {}), ...(te ? { transcriptEn: te } : {}), ...(dt.length > 0 ? { details: dt } : {}),
        ...(ia ? { intention: { answered: ia, note: inote } } : {}),
      });
    }
    out.set(String(r.id), list);
  }
  return out;
}

const MAX_DETAILS = 20;
const MAX_VALUE = 1000;

/** Tolerant parse of the `details` jsonb: anything but an array gives []; entries without a text value are ignored. */
export function parseDetails(v: unknown): FileDetail[] {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return []; } }
  if (!Array.isArray(a)) return [];
  const out: FileDetail[] = [];
  for (const e of a) {
    if (out.length >= MAX_DETAILS) break;
    if (!e || typeof e !== 'object') continue;
    const o = e as Record<string, unknown>;
    const value = typeof o.value === 'string' ? o.value.replace(/\r\n?/g, '\n').trim().slice(0, MAX_VALUE) : typeof o.value === 'number' ? String(o.value) : '';
    if (!value) continue;
    const kind = typeof o.kind === 'string' && o.kind.trim() ? o.kind.trim() : 'other';
    const label = typeof o.label === 'string' && o.label.trim() ? o.label.trim() : null;
    out.push({ kind, value, label });
  }
  return out;
}

const DETAIL_NAMES: Record<string, string> = {
  registration_no: 'Registration no.', chassis_no: 'Chassis no.', engine_no: 'Engine no.', odometer_km: 'Odometer (km)',
  stamp_datetime: 'Photo date/time', stamp_place: 'Photo place', stamp_gps: 'GPS', document_no: 'Document no.',
  document_date: 'Document date', handwritten_note: 'Handwritten note', amount: 'Amount', aadhaar_no: 'Aadhaar no.', pan_no: 'PAN', dl_no: 'DL no.', phone_no: 'Phone',
};

/** Plain name of a detail: the kind's name (a label on a known kind is context, in brackets); `other` uses its label. */
export function detailName(d: FileDetail): string {
  const base = DETAIL_NAMES[d.kind];
  if (!base) return d.label ?? 'Other';
  return d.label && d.label.toLowerCase() !== base.toLowerCase() ? `${base} (${d.label})` : base;
}

/**
 * Transcript as shown: CRLF → LF, trailing spaces per line and runs of blank lines collapsed (paragraphs kept),
 * trimmed; null when empty.
 */
export function cleanTranscript(t: string | null | undefined): string | null {
  if (!t) return null;
  const s = t.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s === '' ? null : s;
}

/** Comments per evidence id, oldest first (blank bodies dropped). */
export function commentsByEvidence(rows: readonly CommentRow[]): Map<string, ServerComment[]> {
  const out = new Map<string, ServerComment[]>();
  for (const r of rows) {
    const body = (r.body ?? '').trim();
    if (!body) continue;
    const c: ServerComment = {
      id: String(r.id), body, author_id: r.author_id ?? null, created_at: String(r.created_at), client_comment_id: r.client_comment_id ?? null,
    };
    const k = String(r.evidence_id);
    const l = out.get(k);
    if (l) l.push(c);
    else out.set(k, [c]);
  }
  for (const l of out.values()) l.sort((a, b) => cmpTime(a.created_at, b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

/**
 * Adds labels and comments to the files. A read that failed (null) keeps what the previous fetch had
 * (`previous`, e.g. the cached files), so a short outage does not blank the info panel.
 */
export function attachInfo(
  files: readonly ServerFile[], labels: readonly LabelRow[] | null, comments: readonly CommentRow[] | null,
  previous: readonly ServerFile[] = [],
): ServerFile[] {
  const lab = labels ? labelsByEvidence(labels) : null;
  const com = comments ? commentsByEvidence(comments) : null;
  const prev = new Map(previous.map((f) => [f.id, f] as const));
  return files.map((f) => ({
    ...f,
    labels: lab ? lab.get(f.id) ?? [] : prev.get(f.id)?.labels ?? [],
    comments: com ? com.get(f.id) ?? [] : prev.get(f.id)?.comments ?? [],
  }));
}

/** Every client_comment_id the server returned (the comment queue drops its sent copies of these). */
export function serverCommentIds(files: readonly Pick<ServerFile, 'comments'>[]): Set<string> {
  const ids = new Set<string>();
  for (const f of files) for (const c of f.comments ?? []) if (c.client_comment_id) ids.add(c.client_comment_id);
  return ids;
}

function cmpTime(a: string, b: string): number {
  const x = Date.parse(a);
  const y = Date.parse(b);
  if (Number.isNaN(x) || Number.isNaN(y)) return a < b ? -1 : a > b ? 1 : 0;
  return x - y;
}
