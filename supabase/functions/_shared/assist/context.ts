// Case context for the text assistant, built from rows the function reads with the CALLER's JWT (RLS decides what is
// visible; docs/17 "Data flow" step 2). Pure: row shapes in, models out. Column names follow docs/17 "Database
// changes" (case_template_fields.assist_mode / draft_enabled / text_shape / text_markup / check_kind / check_group,
// case_templates.judgement / draft_prompt).
import type { CheckKind } from '../crosscheck/index.ts';
import { isTextShape, type TextShape } from './shapes.ts';
import { isRecord } from './text.ts';
import { asOptions, type FieldType, isFieldType } from './values.ts';

const CHECK_KINDS: readonly CheckKind[] = ['date', 'datetime', 'amount', 'reg_no', 'chassis_no', 'engine_no', 'policy_no', 'claim_no', 'name'];
export const ID_CHECK_KINDS: ReadonlySet<CheckKind> = new Set(['reg_no', 'chassis_no', 'engine_no', 'policy_no', 'claim_no']);
const isCheckKind = (v: unknown): v is CheckKind => typeof v === 'string' && (CHECK_KINDS as readonly string[]).includes(v);

// ------------------------------------------------------------------------------------------------
// Rows

export interface TemplateRow {
  id: string;
  judgement?: unknown;
  draft_prompt?: string | null;
}
export interface SectionRow {
  id: string;
  key: string;
  title: string;
  position: number;
  guidance: string | null;
}
export interface FieldRow {
  id: string;
  section_id: string;
  key: string;
  label: string;
  field_type: string;
  source?: string | null;
  is_required: boolean;
  options?: unknown;
  help_text?: string | null;
  position: number;
  assist_mode?: string | null;
  draft_enabled?: boolean | null;
  text_shape?: string | null;
  text_markup?: boolean | null;
  check_kind?: string | null;
  check_group?: string | null;
}
export interface SectionCategoryRow {
  section_id: string;
  category_id: string;
  position: number;
}
export interface CategoryRow {
  id: string;
  code: string;
  name: string;
}
export interface ValueRow {
  field_id: string;
  value: string | null;
  source: string | null;
}
export interface EvidenceRow {
  id: string;
  case_id: string;
  evidence_type: string;
  relevance: string | null;
  withdrawn_at: string | null;
  /** D80: deleted by the operator who sent it (optional for older callers). */
  deleted_at?: string | null;
  /** D86: a recording part outside every crop, or erased after the cut (optional for older callers). */
  cropped_out_at?: string | null;
  server_received_at: string;
  device_captured_at?: string | null;
  original_filename?: string | null;
  task_id?: string | null;
}
export interface LabelRow {
  evidence_id: string;
  category_id: string;
  is_active: boolean;
  description?: string | null;
  transcript?: string | null;
  transcript_en?: string | null;
  source?: string | null;
  created_at?: string | null;
  /** D84: the answer to the file's task intention (LLM rows; null on rows from before label-v6). */
  intention_answered?: string | null;
  intention_note?: string | null;
}
export interface CommentRow {
  evidence_id: string;
  body: string;
  created_at: string;
}
export interface OcrRow {
  evidence_id: string;
  text: string | null;
  is_current?: boolean | null;
  page_no?: number | null;
}
export interface MatchRow {
  evidence_id: string;
  field_id: string;
}
export interface SuggestionRow {
  evidence_id: string;
  field_id: string;
  value: string;
  status?: string | null;
}
export interface ChecklistRow {
  description: string;
  is_mandatory: boolean;
  status: string;
  evidence_count?: number | null;
  position?: number | null;
}
export interface TaskRow {
  id: string;
  title: string;
  status: string;
  /** D84: what the task was to look for (null: none written, or a database from before 20261208600000). */
  intention?: string | null;
}

// ------------------------------------------------------------------------------------------------
// Models

export interface FieldModel {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  options: string[];
  help: string | null;
  required: boolean;
  position: number;
  sectionKey: string;
  assist: 'format' | 'none';
  /** false = `draft: false` (sent as read-only context, never in the output). */
  draft: boolean;
  shape: TextShape | null;
  markup: boolean;
  checkKind: CheckKind | null;
  checkGroup: string | null;
  value: string | null;
  valueSource: string | null;
}
export interface SectionModel {
  id: string;
  key: string;
  title: string;
  position: number;
  guidance: string | null;
  categories: { code: string; name: string }[];
  fields: FieldModel[];
}
export interface Outcome {
  key: string;
  label: string;
  /** field key → fixed value ('' / null = must be empty) */
  sets: Record<string, string | null>;
}
export interface TemplateModel {
  id: string;
  judgement: { outcomes: Outcome[] } | null;
  draftPrompt: string | null;
  sections: SectionModel[];
}

/** A `judgement` jsonb value read defensively; null when absent or not in the documented shape. */
export function readJudgement(v: unknown): { outcomes: Outcome[] } | null {
  if (!isRecord(v) || !Array.isArray(v.outcomes)) return null;
  const outcomes: Outcome[] = [];
  for (const o of v.outcomes) {
    if (!isRecord(o) || typeof o.key !== 'string' || typeof o.label !== 'string') continue;
    const sets: Record<string, string | null> = {};
    if (isRecord(o.sets)) {
      for (const [k, x] of Object.entries(o.sets)) {
        if (x === null) sets[k] = null;
        else if (typeof x === 'string') sets[k] = x;
        else if (typeof x === 'boolean') sets[k] = x ? 'Yes' : 'No';
        else if (typeof x === 'number' && Number.isFinite(x)) sets[k] = String(x);
      }
    }
    outcomes.push({ key: o.key, label: o.label, sets });
  }
  return outcomes.length ? { outcomes } : null;
}

export function buildTemplateModel(
  tpl: TemplateRow,
  sections: SectionRow[],
  fields: FieldRow[],
  sectionCategories: SectionCategoryRow[],
  categories: CategoryRow[],
  values: ValueRow[],
): TemplateModel {
  const cat = new Map(categories.map((c) => [c.id, c]));
  const byField = new Map(values.map((v) => [v.field_id, v]));
  const ordered = [...sections].sort((a, b) => a.position - b.position || a.key.localeCompare(b.key));
  const out: SectionModel[] = ordered.map((s) => ({
    id: s.id,
    key: s.key,
    title: s.title,
    position: s.position,
    guidance: s.guidance,
    categories: sectionCategories
      .filter((r) => r.section_id === s.id)
      .sort((a, b) => a.position - b.position)
      .map((r) => cat.get(r.category_id))
      .filter((c): c is CategoryRow => !!c)
      .map((c) => ({ code: c.code, name: c.name })),
    fields: fields
      .filter((f) => f.section_id === s.id && isFieldType(f.field_type))
      .sort((a, b) => a.position - b.position || a.key.localeCompare(b.key))
      .map((f): FieldModel => {
        const v = byField.get(f.id);
        const type = f.field_type as FieldType;
        return {
          id: f.id,
          key: f.key,
          label: f.label,
          type,
          options: type === 'boolean' ? ['Yes', 'No'] : asOptions(f.options),
          help: f.help_text ?? null,
          required: !!f.is_required,
          position: f.position,
          sectionKey: s.key,
          assist: f.assist_mode === 'format' && type === 'long_text' ? 'format' : 'none',
          draft: f.draft_enabled !== false,
          shape: type === 'long_text' ? (isTextShape(f.text_shape) ? f.text_shape : 'paragraphs') : null,
          markup: type === 'long_text' && f.text_markup === true,
          checkKind: isCheckKind(f.check_kind) ? f.check_kind : null,
          checkGroup: typeof f.check_group === 'string' && f.check_group ? f.check_group : null,
          value: v?.value ?? null,
          valueSource: v?.source ?? null,
        };
      }),
  }));
  return {
    id: tpl.id,
    judgement: readJudgement(tpl.judgement),
    draftPrompt: typeof tpl.draft_prompt === 'string' && tpl.draft_prompt.trim() ? tpl.draft_prompt : null,
    sections: out,
  };
}

export function allFields(t: TemplateModel): FieldModel[] {
  return t.sections.flatMap((s) => s.fields);
}

// ------------------------------------------------------------------------------------------------
// Files

export interface FileModel {
  id: string;
  type: string;
  receivedAt: string;
  capturedAt: string | null;
  name: string | null;
  /** Active labels' categories (code + name), label order. */
  categories: { code: string; name: string }[];
  description: string | null;
  /** D56: verbatim transcript (original language). Not sent to the model when `transcriptEn` exists (D75). */
  transcript: string | null;
  /** D75: English translation of `transcript`, from the same label row; null when the transcript is in English. */
  transcriptEn: string | null;
  comments: string[];
  ocr: string | null;
  /** Template field keys this file is matched to (evidence_field_matches). */
  matchedKeys: string[];
  taskTitle: string | null;
  /** D84: the file's task (null for insurer mail files and office uploads). */
  taskId: string | null;
  /** D84: whether the file answers its task's intention, from the newest LLM answer that gave a verdict. */
  intentionAnswered: IntentionVerdict | null;
  intentionNote: string | null;
}

export const INTENTION_VERDICTS = ['yes', 'partly', 'no', 'not_applicable'] as const;
export type IntentionVerdict = typeof INTENTION_VERDICTS[number];
const isVerdict = (v: unknown): v is IntentionVerdict => typeof v === 'string' && (INTENTION_VERDICTS as readonly string[]).includes(v);

/** D84: the newest label row with a valid verdict (active rows first): its verdict and note travel together. */
function intentionAnswer(labels: LabelRow[]): { answered: IntentionVerdict | null; note: string | null } {
  const rows = labels.filter((l) => isVerdict(l.intention_answered));
  rows.sort((a, b) => (Number(b.is_active) - Number(a.is_active)) || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  const r = rows[0];
  if (!r) return { answered: null, note: null };
  const note = typeof r.intention_note === 'string' && r.intention_note.trim() ? r.intention_note : null;
  return { answered: r.intention_answered as IntentionVerdict, note };
}

/** D84: one line per field task with an intention: what it asked for and how its files answer it. */
export interface TaskIntentionModel {
  title: string;
  status: string;
  intention: string;
  files: number;
  answered: Record<IntentionVerdict | 'pending', number>;
}

/**
 * Tasks with an intention (not cancelled), in title order, with the verdicts of their citable files (`pending` = no
 * verdict yet: still being labelled, or labelled before label-v6). Files come from buildFiles (usable files only), so
 * any exclusion applied there (withdrawn, not relevant, deleted) applies here too.
 */
export function buildTaskIntentions(tasks: TaskRow[], files: FileModel[]): TaskIntentionModel[] {
  return tasks
    .filter((t) => t.status !== 'cancelled' && typeof t.intention === 'string' && t.intention.trim())
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    .map((t) => {
      const own = files.filter((f) => f.taskId === t.id);
      const answered = { yes: 0, partly: 0, no: 0, not_applicable: 0, pending: 0 };
      for (const f of own) answered[f.intentionAnswered ?? 'pending']++;
      return { title: t.title, status: t.status, intention: t.intention as string, files: own.length, answered };
    });
}

/**
 * Files that can be cited: this case, not withdrawn, not deleted by the operator (D80), not a recording part cut away
 * (D86 cropped out / erased), not `not_relevant`, not notes.
 */
export function usableEvidence(rows: EvidenceRow[], caseId: string): EvidenceRow[] {
  return rows
    .filter((e) => e.case_id === caseId && !e.withdrawn_at && !e.deleted_at && !e.cropped_out_at && e.relevance !== 'not_relevant' && e.evidence_type !== 'note')
    .sort((a, b) => (a.server_received_at < b.server_received_at ? -1 : a.server_received_at > b.server_received_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The newest LLM description / transcript of a file (also after an office relabel deactivated it). */
function aiText(labels: LabelRow[], key: 'description' | 'transcript'): string | null {
  return newestWith(labels, key)?.[key] ?? null;
}

/** The label row with the newest non-empty `key` (active rows first). */
function newestWith(labels: LabelRow[], key: 'description' | 'transcript'): LabelRow | null {
  const withText = labels.filter((l) => typeof l[key] === 'string' && (l[key] as string).trim());
  withText.sort((a, b) => (Number(b.is_active) - Number(a.is_active)) || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  return withText.length ? withText[0] : null;
}

/** D75: the transcript's English translation, from the row that carries the chosen transcript (never mixed answers). */
function transcriptTranslation(labels: LabelRow[]): string | null {
  const t = newestWith(labels, 'transcript')?.transcript_en;
  return typeof t === 'string' && t.trim() ? t : null;
}

export function buildFiles(
  caseId: string,
  evidence: EvidenceRow[],
  labels: LabelRow[],
  comments: CommentRow[],
  ocr: OcrRow[],
  matches: MatchRow[],
  categories: CategoryRow[],
  fieldKeyById: Map<string, string>,
  tasks: TaskRow[],
): FileModel[] {
  const cat = new Map(categories.map((c) => [c.id, c]));
  const task = new Map(tasks.map((t) => [t.id, t.title]));
  // SEC-AS-8: rows grouped by file once (was a filter over every row per file: files × rows).
  const by = <T extends { evidence_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      const list = m.get(r.evidence_id);
      if (list) list.push(r);
      else m.set(r.evidence_id, [r]);
    }
    return m;
  };
  const labelsBy = by(labels);
  const commentsBy = by(comments);
  const ocrBy = by(ocr);
  const matchesBy = by(matches);
  return usableEvidence(evidence, caseId).map((e) => {
    const own = labelsBy.get(e.id) ?? [];
    const active = own.filter((l) => l.is_active);
    const intention = intentionAnswer(own);
    const pages = (ocrBy.get(e.id) ?? [])
      .filter((o) => typeof o.text === 'string' && o.text.trim() && o.is_current !== false)
      .sort((a, b) => (a.page_no ?? 1) - (b.page_no ?? 1));
    return {
      id: e.id,
      type: e.evidence_type,
      receivedAt: e.server_received_at,
      capturedAt: e.device_captured_at ?? null,
      name: e.original_filename ?? null,
      categories: [...new Set(active.map((l) => l.category_id))]
        .map((id) => cat.get(id))
        .filter((c): c is CategoryRow => !!c)
        .map((c) => ({ code: c.code, name: c.name })),
      description: aiText(own, 'description'),
      transcript: aiText(own, 'transcript'),
      transcriptEn: transcriptTranslation(own),
      comments: (commentsBy.get(e.id) ?? [])
        .filter((c) => c.body.trim())
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map((c) => c.body),
      ocr: pages.length ? pages.map((p) => p.text as string).join('\n') : null,
      matchedKeys: [...new Set((matchesBy.get(e.id) ?? []).map((m) => fieldKeyById.get(m.field_id)).filter((k): k is string => !!k))].sort(),
      taskTitle: e.task_id ? task.get(e.task_id) ?? null : null,
      taskId: e.task_id ?? null,
      intentionAnswered: intention.answered,
      intentionNote: intention.note,
    };
  });
}
