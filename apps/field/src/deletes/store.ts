import type { PendingDelete } from './types';

/** Persistence for the delete queue. The queue keeps an in-memory copy and writes through. */
export interface DeleteStore {
  load(): Promise<PendingDelete[]>;
  /** Insert or replace by client_request_id. */
  put(d: PendingDelete): Promise<void>;
  remove(clientRequestId: string): Promise<void>;
  clear(): Promise<void>;
}

/** In-memory store for tests; values are copied so tests see only what was persisted. */
export class MemoryDeleteStore implements DeleteStore {
  rows = new Map<string, string>();
  async load(): Promise<PendingDelete[]> {
    return [...this.rows.values()].map((s) => JSON.parse(s) as PendingDelete);
  }
  async put(d: PendingDelete): Promise<void> {
    this.rows.set(d.client_request_id, JSON.stringify(d));
  }
  async remove(id: string): Promise<void> {
    this.rows.delete(id);
  }
  async clear(): Promise<void> {
    this.rows.clear();
  }
}
