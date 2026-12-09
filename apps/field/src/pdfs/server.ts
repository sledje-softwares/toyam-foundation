// request_compiled_pdf / retry_compiled_pdf / own job rows, with the signed-in operator's JWT (RLS, rule 4).
import { classifyPgError, ServerError, type PgErrorLike } from '../outbox/server';
import type { RpcClient } from '../outbox/signedInServer';
import type { PdfJob } from './types';

export interface PdfServer {
  /** Idempotent on client_request_id; returns the job id. Throws ServerError. */
  request(req: { task_id: string; evidence_ids: string[]; title: string; checklist_item_id: string | null; client_request_id: string }): Promise<string>;
  retry(jobId: string): Promise<void>;
}

/** 42501 (not your photo / task closed) -> held no_task; invalid input, withdrawn photo, id used -> rejected. */
const REJECTED = new Set(['22023', '23505', '23514', 'P0002', '55000']);

export function classifyPdfError(e: PgErrorLike): ServerError {
  const code = e.code ?? '';
  if (REJECTED.has(code)) return new ServerError('rejected', code, e.message ?? code);
  const c = classifyPgError(e);
  return c.kind === 'window_closed' ? new ServerError('rejected', '42501', c.message) : c;
}

export function pdfServer(client: RpcClient): PdfServer {
  async function call(fn: string, args: Record<string, unknown>): Promise<unknown> {
    let res;
    try {
      res = await client.rpc(fn, args);
    } catch (e) {
      throw new ServerError('transient', 'network', e instanceof Error ? e.message : String(e));
    }
    if (res.error) throw classifyPdfError({ ...res.error, status: res.status ?? null });
    return res.data;
  }
  return {
    async request(r) {
      const id = await call('request_compiled_pdf', {
        p_task_id: r.task_id, p_evidence_ids: r.evidence_ids, p_title: r.title,
        p_checklist_item_id: r.checklist_item_id, p_client_request_id: r.client_request_id,
      });
      if (typeof id !== 'string' || id.length === 0) throw new ServerError('transient', 'bad_reply');
      return id;
    },
    async retry(jobId) {
      await call('retry_compiled_pdf', { p_job_id: jobId });
    },
  };
}

/** The operator's own job rows of a case (status for the "Making PDF..." rows). */
export const PDF_JOB_COLUMNS = 'id, client_request_id, case_id, title, status, last_error, evidence_id, page_count, created_at';
export type { PdfJob };
