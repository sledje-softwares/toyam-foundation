// delete_own_evidence for a signed-in operator (JWT; the function's own checks apply, rule 4).
import { classifyPgError, ServerError, type PgErrorLike } from '../outbox/server';
import type { RpcClient } from '../outbox/signedInServer';

export interface DeleteReply {
  evidence_id: string;
  /** Server time of the delete (also on a replay). */
  deleted_at: string | null;
  /** The request (or an earlier delete of the same file) was already stored. */
  replayed: boolean;
}

export interface DeleteServer {
  /** Idempotent on client_request_id and on an already deleted file. Throws ServerError. */
  deleteFile(req: { evidence_id: string; client_request_id: string }): Promise<DeleteReply>;
}

/**
 * Refused for good (the file comes back, the operator is told once): file not found among the caller's files
 * (P0002), withdrawn (55000), not a field user / client_request_id used for another file (42501), bad input (class
 * 22, via classifyPgError), and the function not deployed yet (PGRST202 / 42883: a project before
 * 20261208200000). Session refused → auth (paused until Retry or a connectivity change); anything else (network,
 * 5xx) → transient (back-off).
 */
const DELETE_REFUSED = new Set(['P0002', '55000', '42501', '23505', 'PGRST202', '42883']);

export function classifyDeleteError(e: PgErrorLike): ServerError {
  const code = e.code ?? '';
  if (DELETE_REFUSED.has(code)) return new ServerError('rejected', code, e.message ?? code);
  const c = classifyPgError(e);
  // no upload window applies to deletes (D80: allowed after the task closed too)
  return c.kind === 'window_closed' ? new ServerError('rejected', '42501', c.message) : c;
}

export function deleteServer(client: RpcClient): DeleteServer {
  return {
    async deleteFile(req) {
      let res;
      try {
        res = await client.rpc('delete_own_evidence', { p_evidence_id: req.evidence_id, p_client_request_id: req.client_request_id });
      } catch (e) {
        throw new ServerError('transient', 'network', e instanceof Error ? e.message : String(e));
      }
      if (res.error) throw classifyDeleteError({ ...res.error, status: res.status ?? null });
      const d = res.data as { evidence_id?: unknown; deleted_at?: unknown; replayed?: unknown } | null;
      if (!d || typeof d !== 'object') throw new ServerError('transient', 'bad_reply');
      return {
        evidence_id: typeof d.evidence_id === 'string' ? d.evidence_id : req.evidence_id,
        deleted_at: typeof d.deleted_at === 'string' ? d.deleted_at : null,
        replayed: d.replayed === true,
      };
    },
  };
}
