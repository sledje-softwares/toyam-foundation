import type { PendingCrop } from './types';

/** Persistence for the crop queue. The queue keeps an in-memory copy and writes through. */
export interface CropStore {
  load(): Promise<PendingCrop[]>;
  /** Insert or replace by client_crop_id. */
  put(c: PendingCrop): Promise<void>;
  remove(clientCropId: string): Promise<void>;
  clear(): Promise<void>;
}

/** In-memory store for tests; values are copied so tests see only what was persisted. */
export class MemoryCropStore implements CropStore {
  rows = new Map<string, string>();
  async load(): Promise<PendingCrop[]> {
    return [...this.rows.values()].map((s) => JSON.parse(s) as PendingCrop);
  }
  async put(c: PendingCrop): Promise<void> {
    this.rows.set(c.client_crop_id, JSON.stringify(c));
  }
  async remove(id: string): Promise<void> {
    this.rows.delete(id);
  }
  async clear(): Promise<void> {
    this.rows.clear();
  }
}
