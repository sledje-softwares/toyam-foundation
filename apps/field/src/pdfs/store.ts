import type { PendingPdf } from './types';

/** Persistence for the PDF request queue (write-through). */
export interface PdfStore {
  load(): Promise<PendingPdf[]>;
  put(p: PendingPdf): Promise<void>;
  remove(clientRequestId: string): Promise<void>;
  clear(): Promise<void>;
}

/** In-memory store for tests; values are copied so tests see only what was persisted. */
export class MemoryPdfStore implements PdfStore {
  rows = new Map<string, string>();
  async load(): Promise<PendingPdf[]> {
    return [...this.rows.values()].map((s) => JSON.parse(s) as PendingPdf);
  }
  async put(p: PendingPdf): Promise<void> {
    this.rows.set(p.client_request_id, JSON.stringify(p));
  }
  async remove(id: string): Promise<void> {
    this.rows.delete(id);
  }
  async clear(): Promise<void> {
    this.rows.clear();
  }
}
