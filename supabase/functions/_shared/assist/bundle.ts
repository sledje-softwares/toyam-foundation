// Draft input bundle (docs/17 §C2): deterministic (fixed order, stable serialisation), redacted (D66), every untrusted
// string escaped and delimited. JSON lines inside <case_data>, then <judgement>. Files are short handles E1…En,
// numbered by server_received_at then id, only files that can be cited (not withdrawn, not `not_relevant`).
//
// Task intentions (D84): `# Field tasks: what each was to look for` lists each task with an intention and the count of
// its files per verdict; each file line carries `intention_answered` / `intention_note` when its task had one.
//
// Statements (D75): a transcript that has an English translation is sent as `transcript_en` only (the original
// Devanagari text stays in the database and on screen, it is not sent to the model).
//
// Budget: at most MAX_BUNDLE_CHARS. Over it, in this order: OCR excerpts of unmatched files are dropped, transcripts
// (and translations) are cut to 2 000, descriptions of routine files (no field match, no comments) are cut to 160; `truncated: true`.
// Still over: `too_large`.
import { sha256Hex } from '../crosscheck/index.ts';
import type { Finding } from '../crosscheck/index.ts';
import type { FileModel, Outcome, TaskIntentionModel, TemplateModel } from './context.ts';
import { createRedactor, type Redactor } from './redact.ts';
import { clip, escapeData } from './text.ts';

export const MAX_BUNDLE_CHARS = 360_000;
/** Longer than the longest ID number with separators (VID: 16 digits + 3 × 3 separators). */
export const REDACT_MARGIN = 64;
export const CAP = {
  description: 600,
  transcript: 8_000,
  transcriptEn: 12_000,
  transcriptTrimmed: 2_000,
  comment: 1_000,
  commentsPerFile: 20,
  ocr: 1_500,
  routineDescription: 160,
  value: 20_000,
  extractionValue: 1_000,
  checklist: 300,
  task: 200,
  finding: 300,
  notes: 4_000,
  intention: 1_000,
  intentionTrimmed: 300,
  intentionNote: 500,
} as const;

export interface ChecklistItem {
  description: string;
  mandatory: boolean;
  status: string;
  files: number;
}

export interface BundleInput {
  template: TemplateModel;
  files: FileModel[];
  extraction: Record<string, string>;
  checklist: ChecklistItem[];
  findings: Finding[];
  openTasks: string[];
  /** D84: tasks with an intention (buildTaskIntentions); [] or absent = no section. */
  taskIntentions?: TaskIntentionModel[];
  judgement: { id: string; outcome: Outcome; notes: string };
}

export interface Handle {
  handle: string;
  file: FileModel;
}

export interface Bundle {
  /** The user message (case data + judgement), already escaped and redacted. */
  text: string;
  sha256: string;
  handles: Map<string, Handle>;
  context: { files: number; truncated: boolean; redactions: number };
}

export function handlesFor(files: FileModel[]): Map<string, Handle> {
  const m = new Map<string, Handle>();
  files.forEach((f, i) => m.set(`E${i + 1}`, { handle: `E${i + 1}`, file: f }));
  return m;
}

type Trim = 0 | 1 | 2 | 3;

/** Stable JSON: keys in insertion order (we build objects in a fixed order), undefined dropped. */
const line = (o: Record<string, unknown>) => escapeData(JSON.stringify(o));

function render(input: BundleInput, handles: Map<string, Handle>, trim: Trim, red: Redactor): string {
  // SEC-AS-8: clip before redacting (with a margin longer than any ID number, so a number cut at the margin lies
  // wholly beyond `max` and goes with the second clip): redaction never runs over an unbounded OCR / transcript text.
  const r = (s: string | null | undefined, max: number) => (s ? clip(red(clip(s, max + REDACT_MARGIN)), max) : undefined);
  const out: string[] = ['<case_data>', '# Report fields: current values (source: email_parser = insurer mail, office, llm = accepted AI text, suggestion = from a file)'];
  for (const s of input.template.sections) {
    for (const f of s.fields) {
      const v = f.value && f.value.trim() ? f.value : null;
      out.push(line({ field: f.key, section: s.key, value: v ? r(v, CAP.value) : null, source: v ? f.valueSource : undefined, read_only: f.draft ? undefined : true }));
    }
  }
  out.push('# Files');
  for (const { handle, file } of handles.values()) {
    const matched = file.matchedKeys.length > 0;
    const routine = !matched && file.comments.length === 0;
    const desc = trim >= 3 && routine ? CAP.routineDescription : CAP.description;
    const transcript = trim >= 2 ? CAP.transcriptTrimmed : CAP.transcript;
    const transcriptEn = trim >= 2 ? CAP.transcriptTrimmed : CAP.transcriptEn;
    const ocr = file.ocr && (matched || file.type === 'document') && !(trim >= 1 && !matched) ? r(file.ocr, CAP.ocr) : undefined;
    out.push(line({
      ref: handle,
      type: file.type,
      categories: file.categories.map((c) => c.name),
      captured_at: file.capturedAt ?? undefined,
      received_at: file.receivedAt,
      task: r(file.taskTitle, CAP.task),
      description: r(file.description, desc),
      // D75: a statement not written in English goes to the model as its English translation only
      transcript: file.transcriptEn ? undefined : r(file.transcript, transcript),
      transcript_en: file.transcriptEn ? r(file.transcriptEn, transcriptEn) : undefined,
      comments: file.comments.length ? file.comments.slice(0, CAP.commentsPerFile).map((c) => r(c, CAP.comment)) : undefined,
      ocr,
      matched_fields: matched ? file.matchedKeys : undefined,
      intention_answered: file.intentionAnswered ?? undefined,
      intention_note: file.intentionAnswered ? r(file.intentionNote, CAP.intentionNote) : undefined,
    }));
  }
  if (input.taskIntentions?.length) {
    out.push('# Field tasks: what each was to look for (intention) and how many of its files answer it (pending = not yet checked by the AI)');
    for (const t of input.taskIntentions) {
      out.push(line({
        task: r(t.title, CAP.task),
        status: t.status,
        intention: r(t.intention, trim >= 2 ? CAP.intentionTrimmed : CAP.intention),
        files: t.files,
        answered: t.answered,
      }));
    }
  }
  const ext = Object.keys(input.extraction).sort();
  if (ext.length) {
    out.push('# Insurer mail extraction');
    out.push(line(Object.fromEntries(ext.map((k) => [k, r(String(input.extraction[k] ?? ''), CAP.extractionValue) ?? '']))));
  }
  if (input.checklist.length) {
    out.push('# Checklist');
    for (const c of input.checklist) out.push(line({ item: r(c.description, CAP.checklist), mandatory: c.mandatory, status: c.status, files: c.files }));
  }
  if (input.findings.length) {
    out.push('# Cross-check findings');
    for (const f of input.findings) {
      out.push(line({
        group: f.group,
        status: f.status,
        values: f.values.map((v) => ({ source: v.source, field: v.field_key, value: r(v.value, CAP.finding) })),
      }));
    }
  }
  if (input.openTasks.length) {
    out.push('# Open tasks');
    for (const t of input.openTasks) out.push(line({ task: r(t, CAP.task) }));
  }
  out.push('</case_data>');
  const j = input.judgement;
  out.push('<judgement>');
  out.push(line({
    outcome: j.outcome.key,
    label: j.outcome.label,
    fixed_values: Object.fromEntries(Object.keys(j.outcome.sets).sort().map((k) => [k, j.outcome.sets[k] ?? ''])),
  }));
  out.push(escapeData(`Notes: ${r(j.notes, CAP.notes) ?? ''}`));
  out.push('</judgement>');
  return out.join('\n');
}

export type BundleResult = { ok: true; bundle: Bundle } | { ok: false; code: 'too_large'; chars: number };

export function buildBundle(input: BundleInput, maxChars = MAX_BUNDLE_CHARS): BundleResult {
  const handles = handlesFor(input.files);
  for (const trim of [0, 1, 2, 3] as Trim[]) {
    const red = createRedactor();
    const text = render(input, handles, trim, red);
    if (text.length <= maxChars) {
      return {
        ok: true,
        bundle: { text, sha256: sha256Hex(text), handles, context: { files: handles.size, truncated: trim > 0, redactions: red.count } },
      };
    }
    if (trim === 3) return { ok: false, code: 'too_large', chars: text.length };
  }
  return { ok: false, code: 'too_large', chars: 0 };
}
