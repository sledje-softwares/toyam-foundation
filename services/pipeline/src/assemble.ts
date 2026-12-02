// Stage handlers from the configuration, shared by the container entry (main.ts) and the edge function (D76).
// The caller passes what differs: the resizer (sharp in Node, none on the edge), the PDF tools, the OCR engine and,
// for the container only, the manual label model. No node: or npm imports.
import type { Config } from './config.ts';
import type { PipelineDb } from './db.ts';
import type { ObjectStore } from './storage.ts';
import type { ImageResizer, PdfTools } from './media.ts';
import type { Logger } from './log.ts';
import type { FetchLike } from '../../labeller/src/providers.ts';
import { createApiModel } from './models.ts';
import type { LabelModel } from './models.ts';
import { TemplateCache } from './template-context.ts';
import type { OcrEngine } from './ocr-engine.ts';
import { createLabelStage } from './stages/label.ts';
import { createTextExtractStage } from './stages/text-extract.ts';
import { createOcrStage } from './stages/ocr.ts';
import { createFieldSuggestStage } from './stages/field-suggest.ts';
import type { Handler } from './evidence-source.ts';
import type { Stage } from './types.ts';

export interface AssembleDeps {
  db: PipelineDb;
  store: ObjectStore;
  log: Logger;
  pdf: PdfTools;
  resizer: ImageResizer | null;
  ocrEngine: OcrEngine;
  /** container only (LABEL_PROVIDER=manual); absent on the edge function */
  manualModel?: () => LabelModel;
  /** test hook for the provider API */
  fetch?: FetchLike;
  /** replaces the text_extract handler (edge function with PDF text switched off) */
  textExtract?: Handler;
}

export function assembleHandlers(config: Config, deps: AssembleDeps): { handlers: Partial<Record<Stage, Handler>>; stages: Stage[]; templates: TemplateCache } {
  const { db, store, log, pdf } = deps;
  const templates = new TemplateCache(db);

  const apiModel = (ref: NonNullable<Config['label']['primary']>, maxOutputTokens?: number): LabelModel =>
    createApiModel(ref, config.label.apiKeys[ref.provider] ?? '', {
      extras: config.label.effort ? { effort: config.label.effort } : {},
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });

  const handlers: Partial<Record<Stage, Handler>> = {
    text_extract: deps.textExtract
      ?? createTextExtractStage({ db, store, pdf, log, maxBytes: config.maxOriginalBytes, maxPages: config.pdfMaxPages }),
    ocr: createOcrStage({
      db, store, log, engine: deps.ocrEngine,
      maxBytes: config.maxOriginalBytes, maxPages: config.ocr.maxPages, deviceMinConfidence: config.ocr.deviceMinConfidence,
    }),
    field_suggest: createFieldSuggestStage({ db, templates, log, minMatchScore: config.fieldMatchMinScore }),
  };

  const manual = config.label.mode === 'manual' ? deps.manualModel : undefined;
  if (config.label.mode === 'api' || manual) {
    const primary = manual ? manual() : apiModel(config.label.primary as NonNullable<Config['label']['primary']>);
    // D56: the escalation model transcribes statements at high resolution; a transcript needs more output tokens
    const escalation = config.label.mode === 'api' && config.label.escalation ? apiModel(config.label.escalation, config.label.escalationMaxTokens)
      : manual && config.label.manualEscalation ? manual() : null;
    handlers.label = createLabelStage({
      db, store, templates, resizer: deps.resizer, pdf, log, primary, escalation,
      threshold: config.label.threshold, maxOriginalBytes: config.maxOriginalBytes, pdfTextChars: config.label.pdfTextChars,
      ocrExcerptChars: config.label.ocrExcerptChars, escalationEdge: config.label.escalationEdge,
      transcribeCategories: config.label.transcribeCategories,
      pdfDocumentMaxBytes: config.label.pdfDocumentMaxBytes, asIsMaxBytes: config.label.asIsMaxBytes,
    });
  } else {
    // label jobs are not claimed: they stay queued (and the later stages of those files wait behind them)
    log.log('warn', 'labelling_off', { reason: config.label.mode === 'manual' ? 'manual model not available here' : config.label.offReason });
  }

  return { handlers, stages: config.stages.filter((s) => handlers[s]), templates };
}
