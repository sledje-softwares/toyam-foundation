// React bindings (thin, untested): the PDF request queue and the operator's job rows of one case.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { supabase } from '../lib/supabase';
import type { PdfQueue, PdfSnapshot } from './queue';
import { getPdfQueue } from './runtime';
import { PDF_JOB_COLUMNS, pdfServer } from './server';
import type { PdfJob } from './types';

const EMPTY: PdfSnapshot = { requests: [], online: false, paused: false, next_retry_at: null };
const noop = () => () => {};

export function usePdfRequests(): { queue: PdfQueue | null; snapshot: PdfSnapshot } {
  const [queue, setQueue] = useState<PdfQueue | null>(null);
  useEffect(() => {
    let live = true;
    void getPdfQueue().then((q) => { if (live) setQueue(q); }, () => {});
    return () => { live = false; };
  }, []);
  const snapshot = useSyncExternalStore(
    queue ? (cb: () => void) => queue.subscribe(cb) : noop,
    () => (queue ? queue.snapshot() : EMPTY),
  );
  return { queue, snapshot };
}

/** Poll interval while a PDF is being made. */
const POLL_MS = 8000;

/**
 * The operator's own compiled_pdf_jobs rows of the case (RLS: requested_by = me). Re-read when `key` changes (a
 * request was sent, the thread refreshed) and every few seconds while one is queued or running.
 */
export function useCasePdfJobs(caseId: string | null, key: string, online: boolean): { jobs: PdfJob[]; retry: (jobId: string) => Promise<boolean>; reload: () => void } {
  const [jobs, setJobs] = useState<PdfJob[]>([]);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    if (!caseId || !online) return;
    let live = true;
    void (async () => {
      const { data, error } = await supabase.from('compiled_pdf_jobs').select(PDF_JOB_COLUMNS).eq('case_id', caseId)
        .order('created_at', { ascending: true }).limit(100);
      if (live && !error && data) setJobs(data as unknown as PdfJob[]);
    })();
    return () => { live = false; };
  }, [caseId, key, online, tick]);
  const busy = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  useEffect(() => {
    if (!busy || !online) return;
    const t = setInterval(reload, POLL_MS);
    return () => clearInterval(t);
  }, [busy, online, reload]);
  const retry = useCallback(async (jobId: string) => {
    try {
      await pdfServer(supabase).retry(jobId);
      reload();
      return true;
    } catch {
      return false;
    }
  }, [reload]);
  return { jobs, retry, reload };
}
