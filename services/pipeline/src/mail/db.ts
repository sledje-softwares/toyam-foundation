// Mail analysis (D77): database gateway (service role, server-side only) behind an interface so the source is
// tested with a fake. The Supabase client is typed structurally (no npm import: Deno edge runner and Node).
import type { MailFile } from './files.ts';
import type { MailCategory, MailChecklistItem, MailSection, MailText } from './prompt.ts';

/** A row of public.email_analysis_jobs as claim_email_analysis_jobs() returns it. */
export interface MailJob {
  id: number;
  email_id: string;
  case_id: string;
  status: string;
  attempts: number;
  max_attempts: number;
  calls: number;
  files_sent: string[];
  files_skipped: Array<{ evidence_id: string; reason: string }>;
}

/** public.email_analysis_context(job id). */
export interface MailContext {
  job: { id: number; email_id: string; case_id: string; calls: number; attempts: number; files_sent: string[];
         files_skipped: Array<{ evidence_id: string; reason: string }> };
  case: { id: string; status: string; claim_type: string; template_id: string | null };
  email: MailText;
  categories: MailCategory[];
  sections: MailSection[];
  checklist: MailChecklistItem[];
  files: MailFile[];
}

/** One call's results for record_email_analysis(); `usage` absent = skips only, no model call. */
export interface MailRecord {
  model: string;
  provider: string;
  prompt_version: string;
  sent: string[];
  skipped: Array<{ evidence_id: string; reason: string }>;
  labels: Array<{ evidence_id: string; result: Record<string, unknown> }>;
  suggestions: Array<{ action: string; reason: string; category_code: string | null; duplicate_of_item_id: string | null }>;
  usage?: { input_tokens: number; cached_tokens: number; cache_write_tokens: number; output_tokens: number;
            cost_usd: number | null; latency_ms: number; ok: boolean; error_code?: string | null };
}

export interface MailDb {
  claim(limit: number, worker: string, leaseMinutes: number): Promise<MailJob[]>;
  context(jobId: number): Promise<MailContext>;
  record(jobId: number, worker: string, rec: MailRecord): Promise<{ labelled: number; suggestions: number }>;
  release(jobId: number, worker: string): Promise<void>;
  complete(jobId: number, worker: string, status: 'done' | 'failed' | 'skipped', error?: string | null): Promise<void>;
  /** Bytes of an email attachment (Supabase Storage bucket email-raw), at most maxBytes. */
  download(backend: string, path: string, maxBytes: number): Promise<Uint8Array>;
}

export class MailStoreError extends Error {
  retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'MailStoreError';
    this.retryable = retryable;
  }
}

type Res = { data: any; error: { message?: string; code?: string } | null };
export interface MailSupabase {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<Res>;
  storage: { from(bucket: string): { download(path: string): PromiseLike<{ data: Blob | null; error: { message?: string } | null }> } };
}

function must(op: string, r: Res): any {
  if (r.error) throw new Error(`${op}: ${r.error.message ?? 'database error'}`);
  return r.data;
}

/** Bucket of evidence rows with storage_backend = 'supabase' (insurer attachments). */
export const EMAIL_BUCKET = 'email-raw';

export function createSupabaseMailDb(sb: MailSupabase): MailDb {
  return {
    async claim(limit, worker, leaseMinutes) {
      const rows = must('claim_email_analysis_jobs', await sb.rpc('claim_email_analysis_jobs', { p_limit: limit, p_worker: worker, p_lease_minutes: leaseMinutes }));
      return ((rows as MailJob[] | null) ?? []).map((j) => ({ ...j, id: Number(j.id) }));
    },
    async context(jobId) {
      return must('email_analysis_context', await sb.rpc('email_analysis_context', { p_job_id: jobId })) as MailContext;
    },
    async record(jobId, worker, rec) {
      return must('record_email_analysis', await sb.rpc('record_email_analysis', { p_job_id: jobId, p_worker: worker, p_result: rec }));
    },
    async release(jobId, worker) {
      must('release_email_analysis_job', await sb.rpc('release_email_analysis_job', { p_job_id: jobId, p_worker: worker }));
    },
    async complete(jobId, worker, status, error = null) {
      must('complete_email_analysis_job', await sb.rpc('complete_email_analysis_job', { p_job_id: jobId, p_worker: worker, p_status: status, p_error: error }));
    },
    async download(backend, path, maxBytes) {
      if (backend !== 'supabase') throw new MailStoreError(`unsupported storage backend ${backend}`, false);
      const { data, error } = await sb.storage.from(EMAIL_BUCKET).download(path);
      if (error || !data) throw new MailStoreError(`storage download failed: ${error?.message ?? 'no data'}`, true);
      if (data.size > maxBytes) throw new MailStoreError('file larger than the limit', false);
      return new Uint8Array(await data.arrayBuffer());
    },
  };
}
