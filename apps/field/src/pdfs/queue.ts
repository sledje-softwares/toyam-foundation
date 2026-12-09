// PDF request queue (D83): a "Make PDF" is saved on the phone first and sent by itself, oldest first, with the
// outbox's backoff. Every retry reuses the request's client_request_id, so the server stores it once (rule 6).
// Pure: store, server, clock and timer are injected (tested in queue.test.ts).
import { backoffDelay } from '../outbox/backoff';
import { ServerError } from '../outbox/server';
import { checkPdfName, normalisePdfName, PDF_MAX_PHOTOS } from './selection';
import type { PdfServer } from './server';
import type { PdfStore } from './store';
import type { PendingPdf } from './types';

export interface PdfQueueDeps {
  store: PdfStore;
  server: PdfServer;
  uuid: () => string;
  now?: () => Date;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => () => void;
  log?: (m: string) => void;
}

export interface PdfSnapshot { requests: PendingPdf[]; online: boolean; paused: boolean; next_retry_at: string | null }

/** A sent request whose PDF message never arrived is forgotten after this long (the server job row stays). */
export const SENT_KEEP_MS = 7 * 24 * 3_600_000;

export type AddPdfResult = { ok: true; request: PendingPdf } | { ok: false; error: string };

export class PdfQueue {
  private d: Required<Omit<PdfQueueDeps, 'log'>> & { log: (m: string) => void };
  private items: PendingPdf[] = [];
  private online = false;
  private paused = false;
  private failures = 0;
  private nextRetryAt: string | null = null;
  private cancelTimer: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private listeners = new Set<() => void>();
  private snap: PdfSnapshot | null = null;

  constructor(deps: PdfQueueDeps) {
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

  async init(): Promise<void> {
    const loaded = await this.d.store.load();
    const now = this.d.now().getTime();
    const keep: PendingPdf[] = [];
    for (const p of loaded) {
      const at = Date.parse(p.sent_at ?? p.created_at);
      if (p.state === 'sent' && !Number.isNaN(at) && now - at > SENT_KEEP_MS) {
        await this.d.store.remove(p.client_request_id);
        continue;
      }
      if (p.state === 'sending') {
        p.state = 'queued';
        await this.d.store.put(p);
      }
      keep.push(p);
    }
    this.items = keep.sort((a, b) => a.created_at.localeCompare(b.created_at));
    this.changed();
  }

  snapshot(): PdfSnapshot {
    if (!this.snap) this.snap = { requests: this.items.map((p) => ({ ...p, evidence_ids: [...p.evidence_ids] })), online: this.online, paused: this.paused, next_retry_at: this.nextRetryAt };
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

  /** "Make PDF" in the name sheet. */
  async add(input: { case_id: string; task_id: string; evidence_ids: readonly string[]; title: string; checklist_item_id: string | null }): Promise<AddPdfResult> {
    const error = checkPdfName(input.title);
    if (error) return { ok: false, error };
    const ids = [...new Set(input.evidence_ids)];
    if (ids.length === 0) return { ok: false, error: 'Choose at least one photo.' };
    if (ids.length > PDF_MAX_PHOTOS) return { ok: false, error: `Choose at most ${PDF_MAX_PHOTOS} photos.` };
    const p: PendingPdf = {
      client_request_id: this.d.uuid(), case_id: input.case_id, task_id: input.task_id, evidence_ids: ids,
      title: normalisePdfName(input.title), checklist_item_id: input.checklist_item_id, created_at: this.d.now().toISOString(),
      state: 'queued', attempts: 0, last_attempt_at: null, last_error: null, held_reason: null, job_id: null, sent_at: null,
    };
    await this.d.store.put(p);
    this.items.push(p);
    this.changed();
    this.kick();
    return { ok: true, request: { ...p } };
  }

  /** "Remove" on a request that was not sent (never while sending). */
  async remove(clientRequestId: string): Promise<boolean> {
    const p = this.items.find((x) => x.client_request_id === clientRequestId);
    if (!p || p.state === 'sending') return false;
    this.items = this.items.filter((x) => x !== p);
    await this.d.store.remove(clientRequestId);
    this.changed();
    return true;
  }

  /** Server jobs / thread messages confirm these requests: the phone's copies are no longer needed. */
  async confirm(clientRequestIds: ReadonlySet<string>): Promise<void> {
    const gone = this.items.filter((p) => p.state === 'sent' && clientRequestIds.has(p.client_request_id));
    if (gone.length === 0) return;
    this.items = this.items.filter((p) => !gone.includes(p));
    for (const p of gone) await this.d.store.remove(p.client_request_id);
    this.changed();
  }

  /** Retry pressed: held requests of the case go again; backoff reset. */
  async sendNow(caseId?: string): Promise<void> {
    for (const p of this.items) {
      if (p.state === 'held' && (caseId === undefined || p.case_id === caseId)) {
        p.state = 'queued';
        p.held_reason = null;
        await this.d.store.put(p);
      }
    }
    this.paused = false;
    this.resetBackoff();
    this.changed();
    this.kick();
  }

  async wipe(): Promise<number> {
    const unsent = this.items.filter((p) => p.state !== 'sent').length;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.items = [];
    this.paused = false;
    this.resetBackoff();
    await this.d.store.clear();
    this.changed();
    return unsent;
  }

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

  async whenIdle(): Promise<void> {
    while (this.running) await this.running;
  }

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
      const p = this.items.find((x) => x.state === 'queued');
      if (!p) return;
      p.state = 'sending';
      p.attempts += 1;
      p.last_attempt_at = this.d.now().toISOString();
      await this.d.store.put(p);
      this.changed();
      try {
        const id = await this.d.server.request({ task_id: p.task_id, evidence_ids: p.evidence_ids, title: p.title,
          checklist_item_id: p.checklist_item_id, client_request_id: p.client_request_id });
        p.state = 'sent';
        p.job_id = id;
        p.sent_at = this.d.now().toISOString();
        p.last_error = null;
        this.failures = 0;
        await this.d.store.put(p);
        this.changed();
      } catch (e) {
        const err = e instanceof ServerError ? e : new ServerError('transient', 'client', String(e));
        p.last_error = `${err.kind}:${err.code}`;
        if (err.kind === 'rejected' || err.kind === 'window_closed') {
          p.state = 'held';
          p.held_reason = err.code === '42501' ? 'no_task' : 'rejected';
          await this.d.store.put(p);
          this.d.log(`pdf request ${p.client_request_id} held: ${err.code}`);
          this.changed();
          continue;
        }
        p.state = 'queued';
        await this.d.store.put(p);
        if (err.kind === 'auth') {
          this.paused = true;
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
