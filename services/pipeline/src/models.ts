// Label models behind one interface: a provider API (services/labeller/src/providers.ts, retries on 429 / 5xx).
// The `manual` stand-in (folder-based, container only) is in manual-model.ts. No node: or npm imports here: the
// edge function (D76) imports this file.
import { callModel, modelKey, supportsDocuments } from '../../labeller/src/providers.ts';
import type { FetchLike, MediaInput, ModelRef, RequestExtras, Usage } from '../../labeller/src/providers.ts';

export interface LabelRequest {
  /** Stable per evidence + pipeline version + role; names the manual request files. */
  requestId: string;
  system: string;
  instruction: string;
  /** One image, or a PDF document (only for models with `documents: true`), or null (text only). */
  image: MediaInput | null;
  /** For the manual stand-in only: what a human needs to answer (no personal data beyond the image / text). */
  meta: {
    evidence_id: string; template_id: string | null; pipeline_version: string; categories: string[]; fields: string[];
    /** primary (~512 px) or escalation (high resolution, transcript asked for: D56) */
    role?: 'primary' | 'escalation';
    input_source?: string;
    image_edge?: number | null;
  };
  signal?: AbortSignal;
}

export interface LabelReply {
  text: string;
  usage: Usage | null;
  /** provider/model-id that answered (the manual stand-in may name the model it used). */
  model: string;
  latencyMs: number;
}

export interface LabelModel {
  key: string;                         // provider/model-id
  /** Takes a PDF as a document block (D76: scanned PDFs without a renderer). Absent = no. */
  documents?: boolean;
  label(req: LabelRequest): Promise<LabelReply>;
}

export function createApiModel(ref: ModelRef, apiKey: string, opts: {
  fetch?: FetchLike;
  extras?: RequestExtras;
  maxOutputTokens?: number;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
} = {}): LabelModel {
  const key = modelKey(ref);
  const fetchFn: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? (() => Date.now());
  return {
    key,
    documents: supportsDocuments(ref.provider),
    async label(req) {
      const t0 = now();
      const signalled: FetchLike = (url, init) => fetchFn(url, { ...init, ...(req.signal ? { signal: req.signal } : {}) } as typeof init);
      const reply = await callModel(signalled, ref, apiKey, req.system, req.instruction, req.image, {
        maxOutputTokens: opts.maxOutputTokens, extras: opts.extras, sleep: opts.sleep,
      });
      return { text: reply.text, usage: reply.usage, model: key, latencyMs: now() - t0 };
    },
  };
}
