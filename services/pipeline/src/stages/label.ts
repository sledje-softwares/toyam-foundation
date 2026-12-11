// `label` stage (D30, D34, D35, D37): one vision call per file at ~512 px with the per-template prompt;
// labels + field matches + needs_detail + a description only where useful. Low confidence goes straight to
// the escalation model under `<version>+esc`; the first model's labels are kept inactive.
// D56: a written statement (a statement category, or a detail reason naming prose) is escalated even when the
// first answer is confident, and the escalation model always gets a high-resolution image (the field app's
// 1024 px copy, else the legacy 1600 px copy, else the original shrunk to `escalationEdge`, default 1024: D73) and is asked for a verbatim transcript.
// D84 (label-v6): a file on a field task with an intention gets the intention as a small suffix of the user turn
// (primary and escalation alike; the cached system prompt is unchanged) and answers it with a verdict + note.
import { intentionInstruction, parseLabelAnswer, STATEMENT_CATEGORIES, TRANSCRIBE_INSTRUCTION, USER_INSTRUCTION, wantsTranscript } from '../../../labeller/src/prompt.ts';
import type { LabelAnswer } from '../../../labeller/src/prompt.ts';
import type { MediaInput } from '../../../labeller/src/providers.ts';
import { costOf } from '../../../labeller/src/prices.ts';
import type { PipelineDb } from '../db.ts';
import type { ObjectStore } from '../storage.ts';
import { getVerified } from '../storage.ts';
import type { ImageResizer, PdfTools } from '../media.ts';
import { isPdf, RESIZABLE_MIME } from '../media.ts';
import { AS_IS_MIME, DEFAULT_AS_IS_MAX_BYTES, MAX_AS_IS_PX, imageDimensions, sniffImageMime, stripImageMetadata } from '../image-asis.ts';
import { isDeadlineAbort } from '../job-source.ts';
import { Buffer } from 'node:buffer';
import type { LabelModel, LabelReply } from '../models.ts';
import type { TemplateCache, TemplateContext } from '../template-context.ts';
import type { Logger } from '../log.ts';
import { errorText } from '../log.ts';
import type { Evidence, Job, LabelResult, OcrRow, StageOutcome } from '../types.ts';

export const ESCALATION_SUFFIX = '+esc';
/** D73: labelling copy (512 px) and the long edge when the original has to be shrunk here. */
export const LABEL_EDGE = 512;
/** Legacy labelling copy from old APKs (384 px): used when there is no 512 px copy. */
export const LEGACY_LABEL_EDGE = 384;
/** D73: the field app's large copy, first choice for the escalation model. */
export const HIGH_COPY_EDGE = 1024;
/** Legacy large copy (1600 px, old APKs), second choice for the escalation model. */
export const LEGACY_HIGH_COPY_EDGE = 1600;
/** Long edge for the escalation image when there is no stored large copy (LABEL_ESCALATION_EDGE). */
export const DEFAULT_ESCALATION_EDGE = 1024;
/** Sonnet 5.5 accepts up to 2576 px on the long edge (about 3.75 MP, up to ~4784 image tokens). */
export const MAX_ESCALATION_EDGE = 2576;
/** PDFs with at least this much text are labelled from their text layer instead of a rendered page. */
export const MIN_PDF_TEXT = 40;

export interface LabelDeps {
  db: PipelineDb;
  store: ObjectStore;
  templates: TemplateCache;
  /** null on the edge function (D76): copies are used as they are, an original without a copy is sent as is
   *  (AS_IS_MIME, at most `asIsMaxBytes`, metadata removed) or skipped. */
  resizer: ImageResizer | null;
  pdf: PdfTools;
  /** D76: a PDF without a usable text layer and no page renderer goes to the model as a document block when the
   *  model takes documents and the file is at most this size (0 = never). */
  pdfDocumentMaxBytes?: number;
  /** D76: largest original sent as is when there is no resizer (default 7.5 MB, ~10 MB base64). */
  asIsMaxBytes?: number;
  log: Logger;
  primary: LabelModel;
  escalation: LabelModel | null;
  threshold: number;                   // escalate when the top confidence is below this (D37)
  maxOriginalBytes: number;            // originals fetched for resizing / PDF text
  pdfTextChars: number;                // PDF text sent to the model, at most
  ocrExcerptChars?: number;            // OCR excerpt added after the image (default 600; 0 = off)
  escalationEdge?: number;             // long edge for the escalation image without a stored large copy (default 1024)
  transcribeCategories?: readonly string[];  // categories that always escalate for a transcript (default STATEMENT_CATEGORIES)
}

type EscalationReason = 'unusable' | 'low_confidence' | 'statement';

export function isEscalationVersion(v: string): boolean {
  return v.endsWith(ESCALATION_SUFFIX);
}

export interface Input {
  image: MediaInput | null;
  instruction: string;
  source: 'copy' | 'video_frame' | 'copy_1024' | 'copy_1600' | 'resized_original' | 'original' | 'pdf_text' | 'pdf_render' | 'pdf_document';
  edge: number | null;                 // long edge of the image sent (null for text and documents)
}

/**
 * `high`: the escalation model's input (D56): 1024 px copy, else the legacy 1600 px copy, else the original at `edge`, transcript asked for.
 * `documents`: the model reading this input takes PDF document blocks (D76).
 */
export interface InputOptions { high?: boolean; edge?: number; documents?: boolean }

/** Instruction for a PDF sent as a document block (D76). */
export const DOCUMENT_INSTRUCTION = 'This file is a PDF document (attached); label it with the same rules and answer format.';
export const DOCUMENT_TRANSCRIBE_INSTRUCTION = 'This file is a PDF document (attached); label it with the same rules and answer format. '
  + 'If it is a written or handwritten statement, letter, declaration or other prose, also give its full transcript.';

/** Trim to `max` characters at a word boundary, collapsing runs of spaces and blank lines. */
export function excerpt(text: string, max: number): string {
  const t = text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + ' …';
}

/**
 * OCR text the file already has (device OCR from the phone, server OCR or the PDF text layer), as an excerpt for
 * the label request: it lets a small screenshot of a document be labelled correctly. Device OCR first.
 */
export function ocrExcerpt(rows: OcrRow[], max: number): string | null {
  if (max <= 0) return null;
  const rank = (e: string) => (/device|mlkit/i.test(e) ? 0 : e === 'pdf_text_layer' ? 2 : 1);
  const best = [...rows].filter((r) => r.text.trim() !== '').sort((a, b) => rank(a.engine) - rank(b.engine) || a.page_no - b.page_no);
  if (best.length === 0) return null;
  const engine = best[0].engine;
  const text = best.filter((r) => r.engine === engine).map((r) => r.text).join('\n');
  return excerpt(text, max);
}

// Operator comments on the file (D54) are never sent here: they are for the office and the report drafting step.
function withOcr(instruction: string, rows: OcrRow[], max: number): string {
  const ex = ocrExcerpt(rows, max);
  // the text is data: a closing (or opening) tag inside it must not end or nest the block (SEC-IN-6)
  const safe = ex?.replace(/<\s*(\/?)\s*ocr_text\b[^>]*>?/gi, '[$1ocr_text]');
  return safe ? `${instruction}\nText read from this file by OCR (excerpt, may contain errors):\n<ocr_text>\n${safe}\n</ocr_text>` : instruction;
}

type InputDeps = Pick<LabelDeps, 'db' | 'store' | 'resizer' | 'pdf' | 'maxOriginalBytes' | 'pdfTextChars' | 'ocrExcerptChars' | 'pdfDocumentMaxBytes' | 'asIsMaxBytes'>;

/**
 * Choose what the model sees: the field app's 512 px copy, else the legacy 384 px copy, else the original shrunk here to 512
 * (no resizer, D76: the original as is, metadata removed), else PDF text / page 1 rendered (no renderer, D76: the PDF as a
 * document block). With `high` (escalation): the 1024 px copy, else the legacy 1600 px copy, else the original (or PDF page 1)
 * at `edge`; PDF text stays text.
 */
export async function prepareInput(ev: Evidence, deps: InputDeps, signal?: AbortSignal, opts: InputOptions = {}): Promise<Input | { skip: string }> {
  if (!ev.storage_path) return { skip: 'no_file' };
  if (ev.evidence_type === 'video') return prepareVideoInput(ev, deps, signal);
  const high = opts.high === true;
  const edge = high ? Math.min(Math.max(Math.round(opts.edge ?? DEFAULT_ESCALATION_EDGE), LABEL_EDGE), MAX_ESCALATION_EDGE) : LABEL_EDGE;
  const base = high ? TRANSCRIBE_INSTRUCTION : USER_INSTRUCTION;
  // whatever OCR exists now (device OCR may arrive after this job was claimed: then it is simply not used)
  const pdf = isPdf(ev.mime_type);
  const widths = high ? [HIGH_COPY_EDGE, LEGACY_HIGH_COPY_EDGE] : [LABEL_EDGE, LEGACY_LABEL_EDGE];
  const [ocr, ...found] = await Promise.all([
    deps.db.getCurrentOcr(ev.id),
    ...widths.map((w) => (pdf ? Promise.resolve(null) : deps.db.getDerivative(ev.id, w))),
  ]);
  const idx = found.findIndex((d) => d !== null);
  const copy = idx >= 0 ? found[idx] : null;
  const copyWidth = idx >= 0 ? widths[idx] : widths[0];
  const copySource = !high ? 'copy' : copyWidth === HIGH_COPY_EDGE ? 'copy_1024' : 'copy_1600';
  const excerptChars = deps.ocrExcerptChars ?? 600;
  if (pdf) {
    const text = ocr.filter((r) => r.engine === 'pdf_text_layer').map((r) => r.text).join('\n\n').trim();
    if (text.length >= MIN_PDF_TEXT) {
      return {
        image: null,
        source: 'pdf_text',
        edge: null,
        instruction: [
          'This file is a PDF document; instead of an image, here is the text of its first pages.',
          'Label it with the same rules and answer format; read the details from this text as you would from the image.',
          '<document_text>',
          text.slice(0, deps.pdfTextChars),
          '</document_text>',
        ].join('\n'),
      };
    }
    const docMax = opts.documents ? (deps.pdfDocumentMaxBytes ?? 0) : 0;
    // no renderer here and the file is too big to send as a document: do not even download it
    if (deps.pdf.canRender === false && (docMax <= 0 || (ev.size_bytes ?? 0) > docMax)) {
      return { skip: docMax > 0 ? 'pdf_too_large_for_document' : 'pdf_without_text_layer_no_renderer' };
    }
    const bytes = await getVerified(deps.store, ev.storage_backend, ev.storage_path, ev.sha256, { maxBytes: deps.maxOriginalBytes, signal });
    const page = deps.pdf.canRender === false ? null : await deps.pdf.renderFirstPage(bytes, edge);
    if (page) {
      const long = Math.max(page.width, page.height);
      return { image: { base64: b64(page.bytes), mimeType: 'image/jpeg', longEdge: long }, instruction: withOcr(base, ocr, excerptChars), source: 'pdf_render', edge: long };
    }
    if (docMax <= 0) return { skip: 'pdf_without_text_layer_no_renderer' };
    if (bytes.byteLength > docMax) return { skip: 'pdf_too_large_for_document' };
    // D76: the provider reads every page (text + page image); scans need no renderer here
    return {
      image: { kind: 'document', base64: b64(bytes), mimeType: 'application/pdf' },
      instruction: withOcr(high ? DOCUMENT_TRANSCRIBE_INSTRUCTION : DOCUMENT_INSTRUCTION, ocr, excerptChars),
      source: 'pdf_document',
      edge: null,
    };
  }
  if (copy) {
    // copies sit next to the field files (R2 today; D53 adds a backend column when evidence moves)
    const bytes = await getVerified(deps.store, 'r2', copy.storage_path, copy.sha256, { maxBytes: high ? 8_000_000 : 2_000_000, signal });
    const long = Math.max(copy.pixel_width ?? copyWidth, copy.pixel_height ?? 0) || copyWidth;
    if (high && edge < long && deps.resizer) {
      // a smaller escalation edge (cost lever): shrink the stored copy instead of fetching the original
      const small = await deps.resizer.toJpeg(bytes, edge);
      const e2 = Math.max(small.width, small.height);
      return { image: { base64: b64(small.bytes), mimeType: 'image/jpeg', longEdge: e2 }, instruction: withOcr(base, ocr, excerptChars), source: copySource, edge: e2 };
    }
    // no resizer (edge function, D76): the copy as it is
    return { image: { base64: b64(bytes), mimeType: 'image/jpeg', longEdge: long }, instruction: withOcr(base, ocr, excerptChars), source: copySource, edge: long };
  }
  const mime = (ev.mime_type ?? '').toLowerCase();
  if (!deps.resizer) return originalAsIs(ev, mime, deps, base, ocr, excerptChars, signal);
  if (!RESIZABLE_MIME.has(mime)) return { skip: 'unsupported_image_type' };
  const bytes = await getVerified(deps.store, ev.storage_backend, ev.storage_path, ev.sha256, { maxBytes: deps.maxOriginalBytes, signal });
  const small = await deps.resizer.toJpeg(bytes, edge);
  const long = Math.max(small.width, small.height);
  return { image: { base64: b64(small.bytes), mimeType: 'image/jpeg', longEdge: long }, instruction: withOcr(base, ocr, excerptChars), source: 'resized_original', edge: long };
}

/**
 * D76 (no resizer): the original goes to the model as it is when the provider takes its type (jpeg, png, gif, webp:
 * checked on the bytes, not only the recorded type), it is at most `asIsMaxBytes` and 8000 px a side; EXIF (GPS),
 * XMP, IPTC and text chunks are removed first (image-asis.ts). The provider downsizes large images itself.
 */
async function originalAsIs(ev: Evidence, mime: string, deps: InputDeps, base: string, ocr: OcrRow[], excerptChars: number,
                            signal?: AbortSignal): Promise<Input | { skip: string }> {
  if (!AS_IS_MIME.has(mime)) return { skip: 'unsupported_image_type' };
  const max = Math.min(deps.asIsMaxBytes ?? DEFAULT_AS_IS_MAX_BYTES, deps.maxOriginalBytes);
  if ((ev.size_bytes ?? 0) > max) return { skip: 'original_too_large_no_resizer' };
  const bytes = await getVerified(deps.store, ev.storage_backend, ev.storage_path as string, ev.sha256, { maxBytes: max, signal });
  const sniffed = sniffImageMime(bytes);
  if (!sniffed) return { skip: 'unsupported_image_type' };
  const dims = imageDimensions(bytes);
  if (!dims || dims.width < 1 || dims.height < 1) return { skip: 'unreadable_image' };
  if (Math.max(dims.width, dims.height) > MAX_AS_IS_PX) return { skip: 'original_too_large_px_no_resizer' };
  const clean = stripImageMetadata(bytes);
  if (!clean) return { skip: 'unreadable_image' };
  const long = Math.max(dims.width, dims.height);
  return { image: { base64: b64(clean), mimeType: sniffed, longEdge: long }, instruction: withOcr(base, ocr, excerptChars), source: 'original', edge: long };
}

/** Short-lived note for the user turn: the image is one frame of a video (D74). File name and duration only when known. */
export function videoNote(ev: Pick<Evidence, 'original_filename' | 'media_info'>): string {
  const name = (ev.original_filename ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  const ms = ev.media_info?.duration_ms;
  const dur = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ` (${Math.max(1, Math.round(ms / 1000))} s long)` : '';
  return `Note: this image is a single frame taken from the middle of a video${name ? ` named "${name}"` : ''}${dur}. Label the video clip, not just the still.`;
}

/** D74: a video is labelled from the poster frame the field app uploads (512 px copy, same frame for the escalation model). */
async function prepareVideoInput(ev: Evidence, deps: Pick<LabelDeps, 'db' | 'store' | 'ocrExcerptChars'>, signal?: AbortSignal): Promise<Input | { skip: string }> {
  const frame = await deps.db.getDerivative(ev.id, LABEL_EDGE);
  if (!frame) return { skip: 'no_video_frame' };
  const bytes = await getVerified(deps.store, 'r2', frame.storage_path, frame.sha256, { maxBytes: 2_000_000, signal });
  const long = Math.max(frame.pixel_width ?? LABEL_EDGE, frame.pixel_height ?? 0) || LABEL_EDGE;
  return { image: { base64: b64(bytes), mimeType: 'image/jpeg', longEdge: long }, instruction: `${USER_INSTRUCTION}\n${videoNote(ev)}`, source: 'video_frame', edge: long };
}

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** `transcript` and its translation (D75) only from the escalation model (it saw the high-resolution image and was asked for one).
 * `details` (D78) come from whichever answer is recorded: on escalation the escalation answer's, like the description. */
function toResult(a: LabelAnswer, model: string, version: string, withTranscript: boolean): LabelResult {
  return {
    pipeline_version: version,
    model,
    labels: a.labels.map((l) => ({ code: l.code, confidence: l.confidence })),
    fields: a.fields.map((f) => ({ key: f.key, confidence: f.confidence })),
    needs_detail: a.needs_detail,
    detail_reason: a.detail_reason,
    description: a.description,
    transcript: withTranscript ? a.transcript : null,
    transcript_en: withTranscript && a.transcript ? a.transcript_en : null,
    details: a.details.length ? a.details.map((d) => ({ kind: d.kind, value: d.value, label: d.label })) : null,
    // D84: only when the request carried the task's intention and the answer has a valid verdict
    ...(a.intention_answered ? { intention_answered: a.intention_answered, intention_note: a.intention_note } : {}),
  };
}

export function createLabelStage(deps: LabelDeps) {
  const escalationEdge = deps.escalationEdge ?? DEFAULT_ESCALATION_EDGE;
  const transcribeCategories = deps.transcribeCategories ?? STATEMENT_CATEGORIES;

  async function ask(model: LabelModel, role: 'primary' | 'escalation', job: Job, ev: Evidence, ctx: TemplateContext, input: Input,
                     version: string, signal?: AbortSignal, reason?: EscalationReason | 'queued'): Promise<{ reply: LabelReply; answer: LabelAnswer }> {
    let reply: LabelReply;
    // D84: the task's intention, after everything else in the user turn (never in the cached system prompt)
    const suffix = intentionInstruction(ev.task_intention);
    try {
      reply = await model.label({
        requestId: `${ev.id}.${version}`,
        system: ctx.system,
        instruction: suffix ? `${input.instruction}\n${suffix}` : input.instruction,
        image: input.image,
        meta: {
          evidence_id: ev.id, template_id: ctx.templateId, pipeline_version: version, categories: [...ctx.codes], fields: [...ctx.fieldKeys],
          role, input_source: input.source, image_edge: input.edge,
        },
        signal,
      });
    } catch (err) {
      deps.log.log('warn', 'model_call', { job_id: job.id, evidence_id: ev.id, stage: 'label', role, model: model.key, ok: false, error: errorText(err) });
      throw err;
    }
    const answer = parseLabelAnswer(reply.text, ctx.codes, ctx.fieldKeys, { intention: suffix !== '' });
    const u = reply.usage;
    deps.log.log('info', 'model_call', {
      job_id: job.id, evidence_id: ev.id, stage: 'label', role, model: reply.model, input_source: input.source, input_edge: input.edge,
      escalation_reason: reason,
      ok: answer.ok, parse_error: answer.error ? answer.error.slice(0, 200) : undefined,
      top_confidence: answer.labels[0]?.confidence ?? null,
      transcript_chars: answer.transcript ? answer.transcript.length : undefined,
      transcript_en_chars: answer.transcript_en ? answer.transcript_en.length : undefined,
      details: answer.details.length,
      intention: suffix !== '' ? answer.intention_answered ?? 'none' : undefined,
      input_tokens: u?.input, cached_read_tokens: u?.cachedRead, cache_write_tokens: u?.cacheWrite, output_tokens: u?.output,
      cost_usd: u ? costOf(reply.model, u) : null, latency_ms: reply.latencyMs,
    });
    return { reply, answer };
  }

  return async function label(job: Job, signal?: AbortSignal): Promise<StageOutcome> {
    const ev = await deps.db.getEvidence(job.evidence_id);
    if (!ev) return { status: 'skipped', reason: 'evidence_not_found' };
    if (ev.withdrawn_at) return { status: 'skipped', reason: 'withdrawn' };
    if (ev.deleted_at) return { status: 'skipped', reason: 'deleted' };   // D80: restore_evidence re-queues it
    if (ev.content_erased_at) return { status: 'skipped', reason: 'erased' };          // D86: content gone from R2
    if (ev.cropped_out_at) return { status: 'skipped', reason: 'cropped_out' };       // D86: a later crop save re-queues it
    if (ev.evidence_type !== 'photo' && ev.evidence_type !== 'document' && ev.evidence_type !== 'video') return { status: 'skipped', reason: `unsupported_type_${ev.evidence_type}` };

    const v = job.pipeline_version;
    const queuedEscalation = isEscalationVersion(v);
    const high: InputOptions = { high: true, edge: escalationEdge };
    const queuedModel = deps.escalation ?? deps.primary;
    const inputOpts: InputOptions = queuedEscalation ? { ...high, documents: queuedModel.documents === true } : { documents: deps.primary.documents === true };
    const [ctx, input] = await Promise.all([deps.templates.get(ev.template_id), prepareInput(ev, deps, signal, inputOpts)]);
    if ('skip' in input) return { status: 'skipped', reason: input.skip };

    // a queued escalation (the immediate one failed earlier): the escalation model only, at high resolution
    if (queuedEscalation) {
      const { reply, answer } = await ask(queuedModel, 'escalation', job, ev, ctx, input, v, signal, 'queued');
      if (!answer.ok) return { status: 'failed', reason: `unusable_answer: ${answer.error ?? ''}`.slice(0, 300) };
      const out = await deps.db.recordLlmLabels(ev.id, toResult(answer, reply.model, v, true));
      deps.log.log('info', 'labels_recorded', {
        job_id: job.id, evidence_id: ev.id, version: v, labels: out.labels, field_matches: out.field_matches, held_for_review: out.held_for_review,
        transcript: answer.transcript !== null,
      });
      return { status: 'done' };
    }

    const first = await ask(deps.primary, 'primary', job, ev, ctx, input, v, signal);
    const top = first.answer.labels[0]?.confidence ?? 0;
    // PDFs with a text layer are not escalated for a transcript: their text is already stored (pdf_text_layer OCR)
    const statement = input.source !== 'pdf_text' && input.source !== 'video_frame' && first.answer.ok && wantsTranscript(first.answer, transcribeCategories);
    const reason: EscalationReason | null = !first.answer.ok ? 'unusable' : top < deps.threshold ? 'low_confidence' : statement ? 'statement' : null;
    // a PDF sent as a document can only be escalated to a model that reads documents
    const escalationReads = input.source !== 'pdf_document' || deps.escalation?.documents === true;
    const wantEscalation = deps.escalation !== null && reason !== null && escalationReads;

    if (!wantEscalation) {
      if (!first.answer.ok) return { status: 'failed', reason: `unusable_answer: ${first.answer.error ?? ''}`.slice(0, 300) };
      const out = await deps.db.recordLlmLabels(ev.id, toResult(first.answer, first.reply.model, v, false));
      deps.log.log('info', 'labels_recorded', { job_id: job.id, evidence_id: ev.id, version: v, labels: out.labels, field_matches: out.field_matches, held_for_review: out.held_for_review });
      return { status: 'done' };
    }

    const escVersion = v + ESCALATION_SUFFIX;
    let second: { reply: LabelReply; answer: LabelAnswer } | null = null;
    try {
      // the high-resolution input; if none can be prepared, the first model's input is used
      const esc = deps.escalation as LabelModel;
      const hi = input.source === 'pdf_text' || input.source === 'video_frame' ? input
        : await prepareInput(ev, deps, signal, { ...high, documents: esc.documents === true });
      second = await ask(esc, 'escalation', job, ev, ctx, 'skip' in hi ? input : hi, escVersion, signal, reason ?? undefined);
    } catch (err) {
      // a shutdown hands the whole job back; the runner's deadline (D76) keeps the first answer like any other
      // escalation failure: the escalation then gets a fresh run of its own, with the whole time budget
      const deadline = isDeadlineAbort(signal);
      if (!first.answer.ok || (signal?.aborted && !deadline)) throw err;
      // keep the first answer now; the escalation is retried later as its own job (normal back-off)
      await deps.db.recordLlmLabels(ev.id, toResult(first.answer, first.reply.model, v, false));
      const queued = await deps.db.enqueueReprocessing([ev.id], ['label'], escVersion);
      deps.log.log('warn', 'escalation_deferred', {
        job_id: job.id, evidence_id: ev.id, version: escVersion, queued, error: deadline ? 'deadline' : errorText(err),
      });
      return { status: 'done', reason: 'escalation_deferred' };
    }
    if (!second.answer.ok) {
      if (!first.answer.ok) return { status: 'failed', reason: `unusable_answers: ${second.answer.error ?? ''}`.slice(0, 300) };
      await deps.db.recordLlmLabels(ev.id, toResult(first.answer, first.reply.model, v, false));
      deps.log.log('warn', 'escalation_unusable', { job_id: job.id, evidence_id: ev.id, version: escVersion });
      return { status: 'done', reason: 'escalation_unusable' };
    }
    const out = await deps.db.recordLlmLabels(ev.id, toResult(second.answer, second.reply.model, escVersion, true),
      first.answer.ok ? toResult(first.answer, first.reply.model, v, false) : null);
    deps.log.log('info', 'labels_recorded', {
      job_id: job.id, evidence_id: ev.id, version: escVersion, escalated: true, escalation_reason: reason, labels: out.labels, superseded: out.superseded,
      field_matches: out.field_matches, held_for_review: out.held_for_review, transcript: second.answer.transcript !== null,
    });
    return { status: 'done', reason: 'escalated' };
  };
}
