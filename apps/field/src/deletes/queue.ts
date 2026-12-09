// Delete queue (D80): "Delete this file" is saved on the phone first and sent by itself, oldest first, with the
// outbox's backoff (30 s → 30 min, jitter). Every retry reuses the entry's client_request_id, so the server stores the
// delete once (delete_own_evidence is idempotent on it). The file leaves the thread at once, offline too
// (pendingDeleteIds); a refusal (file not found among the operator's files, withdrawn) is kept as `refused` until
// the app has told the operator once (acknowledge), then dropped, and the file is back in the thread.
// Pure: store, server, clock and timer are injected (tested in queue.test.ts).
import { backoffDelay } from '../outbox/backoff';
import { ServerError } from '../outbox/server';
import type { DeleteServer } from './server';
import type { DeleteStore } from './store';
import { hidesFile, isUnsentDelete, type PendingDelete } from './types';

export interface DeleteQueueDeps {
  store: DeleteStore;
  server: DeleteServer;
  uuid: () => string;
  now?: () => Date;
  random?: () => number;
  /** Schedule a retry; returns a cancel function. */
  setTimer?: (fn: () => void, ms: number) => () => void;
  log?: (m: string) => void;
}

export interface DeleteSnapshot {
  deletes: PendingDelete[];
  online: boolean;
  /** Session refused: sending waits for the next Retry / connectivity change. */
  paused: boolean;
  next_retry_at: string | null;
}

/** A done delete that no fetch confirmed (file restored at once, case gone) is forgotten after this long. */
export const DONE_KEEP_MS = 7 * 24 * 3_600_000;

export type AddDeleteResult = { ok: true; entry: PendingDelete } | { ok: false; error: string };

export const DELETE_NOT_SENT_TEXT = 'This file is not on the server yet. Remove it from the Outbox instead.';

export class DeleteQueue {
  private d: Required<Omit<DeleteQueueDeps, 'log'>> & { log: (m: string) => void };
  private items: PendingDelete[] = [];
  private online = false;
  private paused = false;
  private failures = 0;
  private nextRetryAt: string | null = null;
  private cancelTimer: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private listeners = new Set<() => void>();
  private snap: DeleteSnapshot | null = null;

  constructor(deps: DeleteQueueDeps) {
    this.d = {
      now: () => new Date(),
      random: Math.random,
      setTimer: (fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
      log: () => {},
      ...deps,
    };
  }

  /** Reloads the queue; a delete cut off mid-send goes back to queued; old done entries are dropped. */
  async init(): Promise<void> {
    const loaded = await this.d.store.load();
    const now = this.d.now().getTime();
    const keep: PendingDelete[] = [];
    for (const x of loaded) {
      const at = Date.parse(x.done_at ?? x.created_at);
      if (x.state === 'done' && !Number.isNaN(at) && now - at > DONE_KEEP_MS) {
        await this.d.store.remove(x.client_request_id);
        continue;
      }
      if (x.state === 'sending') {
        x.state = 'queued';
        await this.d.store.put(x);
      }
      keep.push(x);
    }
    this.items = keep.sort((a, b) => a.created_at.localeCompare(b.created_at));
    this.changed();
  }

  snapshot(): DeleteSnapshot {
    if (!this.snap) {
      this.snap = { deletes: this.items.map((x) => ({ ...x })), online: this.online, paused: this.paused, next_retry_at: this.nextRetryAt };
    }
    return this.snap;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    if (online) {
      this.paused = false;
      this.resetBackoff();
    }
    this.changed();
    if (online) this.kick();
  }

  /**
   * Delete confirmed in the file's info panel. Only for files already on the server (evidence id). A second Delete of
   * the same file while the first is still on the phone returns the first entry (one request per file).
   */
  async add(input: { case_id: string; evidence_id: string }): Promise<AddDeleteResult> {
    if (!input.evidence_id) return { ok: false, error: DELETE_NOT_SENT_TEXT };
    const cur = this.items.find((x) => x.evidence_id === input.evidence_id && hidesFile(x));
    if (cur) return { ok: true, entry: { ...cur } };
    // an earlier refusal of this file is replaced by the new try
    const old = this.items.filter((x) => x.evidence_id === input.evidence_id);
    for (const x of old) await this.d.store.remove(x.client_request_id);
    this.items = this.items.filter((x) => !old.includes(x));
    const entry: PendingDelete = {
      client_request_id: this.d.uuid(),
      case_id: input.case_id,
      evidence_id: input.evidence_id,
      created_at: this.d.now().toISOString(),
      state: 'queued',
      attempts: 0,
      last_attempt_at: null,
      last_error: null,
      refused_code: null,
      deleted_at: null,
      done_at: null,
    };
    await this.d.store.put(entry);
    this.items.push(entry);
    this.changed();
    this.kick();
    return { ok: true, entry: { ...entry } };
  }

  /** Retry: resets the backoff and the session pause (all deletes share one backoff). */
  async sendNow(): Promise<void> {
    this.paused = false;
    this.resetBackoff();
    this.changed();
    this.kick();
  }

  /**
   * A thread fetch read these files as deleted on the server (evidence.deleted_at set): the phone's done entries are
   * no longer needed (the fetched files now keep them out of the thread).
   */
  async confirm(serverDeletedIds: ReadonlySet<string>): Promise<void> {
    const gone = this.items.filter((x) => x.state === 'done' && serverDeletedIds.has(x.evidence_id));
    if (gone.length === 0) return;
    this.items = this.items.filter((x) => !gone.includes(x));
    for (const x of gone) await this.d.store.remove(x.client_request_id);
    this.changed();
  }

  /** The operator was told about this refusal: drop it (the file is back in the thread). */
  async acknowledge(clientRequestId: string): Promise<void> {
    const x = this.items.find((i) => i.client_request_id === clientRequestId && i.state === 'refused');
    if (!x) return;
    this.items = this.items.filter((i) => i !== x);
    await this.d.store.remove(clientRequestId);
    this.changed();
  }

  /** Sign-out: everything goes. Returns how many deletes were never sent. */
  async wipe(): Promise<number> {
    const unsent = this.items.filter(isUnsentDelete).length;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.items = [];
    this.paused = false;
    this.resetBackoff();
    await this.d.store.clear();
    this.changed();
    return unsent;
  }

  /** One sending pass (also from the background task). Resolves when it stops. */
  run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.pass();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** Tests: resolves once no pass is running. */
  async whenIdle(): Promise<void> {
    while (this.running) await this.running;
  }

  // ---------------------------------------------------------------- internals

  private kick(): void {
    void this.run();
  }

  private resetBackoff(): void {
    this.failures = 0;
    this.nextRetryAt = null;
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private async pass(): Promise<void> {
    while (this.online && !this.paused && this.nextRetryAt === null) {
      const x = this.items.find((i) => i.state === 'queued');
      if (!x) return;
      x.state = 'sending';
      x.attempts += 1;
      x.last_attempt_at = this.d.now().toISOString();
      await this.d.store.put(x);
      this.changed();
      try {
        const r = await this.d.server.deleteFile({ evidence_id: x.evidence_id, client_request_id: x.client_request_id });
        x.state = 'done';
        x.deleted_at = r.deleted_at;
        x.done_at = this.d.now().toISOString();
        x.last_error = null;
        this.failures = 0;
        await this.d.store.put(x);
        this.changed();
      } catch (e) {
        const err = e instanceof ServerError ? e : new ServerError('transient', 'client', String(e));
        x.last_error = err.kind + ':' + err.code;
        if (err.kind === 'rejected' || err.kind === 'window_closed') {
          x.state = 'refused';
          x.refused_code = err.code;
          await this.d.store.put(x);
          this.d.log('delete ' + x.client_request_id + ' refused: ' + err.code);
          this.changed();
          continue; // the next delete may be fine
        }
        x.state = 'queued';
        await this.d.store.put(x);
        if (err.kind === 'auth') {
          this.paused = true; // until Retry or a connectivity change
        } else {
          this.failures += 1;
          const ms = backoffDelay(this.failures, this.d.random);
          this.nextRetryAt = new Date(this.d.now().getTime() + ms).toISOString();
          this.cancelTimer = this.d.setTimer(() => {
            this.cancelTimer = null;
            this.nextRetryAt = null;
            this.changed();
            this.kick();
          }, ms);
        }
        this.changed();
        return;
      }
    }
  }

  private changed(): void {
    this.snap = null;
    for (const l of this.listeners) l();
  }
}

/** Evidence ids out of the thread because of the phone's deletes (optionally of one case). */
export function pendingDeleteIds(deletes: readonly PendingDelete[], caseId?: string): Set<string> {
  return new Set(deletes.filter((x) => hidesFile(x) && (caseId === undefined || x.case_id === caseId)).map((x) => x.evidence_id));
}
