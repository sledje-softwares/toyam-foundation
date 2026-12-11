// Crop request queue (D86): "Save crops" is kept on the phone first and sent by itself, oldest first, with the
// outbox's backoff (like the comment / PDF queues). Every retry reuses the save's client_crop_id, so the server stores
// it once (rule 6). A save waits while parts of its recording are still on the phone: the server only accepts crops
// once every part is there (recording_incomplete). Pure: store, server, clock, timer and the "parts still on the
// phone" check are injected (tested in queue.test.ts).
import { backoffDelay } from '../outbox/backoff';
import { ServerError } from '../outbox/server';
import { CROP_WAIT_CODES, heldText, type CropServer } from './server';
import type { CropStore } from './store';
import { cropsForServer, cropsProblem, type Crop } from './timeline';
import type { PendingCrop } from './types';

export interface CropQueueDeps {
  store: CropStore;
  server: CropServer;
  uuid: () => string;
  /** True while parts of the recording are still on the phone (queued / uploading / held in the outbox). */
  partsPending: (recordingId: string) => boolean;
  now?: () => Date;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => () => void;
  log?: (m: string) => void;
}

export interface CropSnapshot { saves: PendingCrop[]; online: boolean; paused: boolean; next_retry_at: string | null }

/** A sent save that no thread fetch confirmed is forgotten after this long (the server row stays). */
export const CROP_SENT_KEEP_MS = 7 * 24 * 3_600_000;

export type AddCropResult = { ok: true; save: PendingCrop } | { ok: false; error: string };

export class CropQueue {
  private d: Required<Omit<CropQueueDeps, 'log'>> & { log: (m: string) => void };
  private items: PendingCrop[] = [];
  private online = false;
  private paused = false;
  private failures = 0;
  private nextRetryAt: string | null = null;
  private cancelTimer: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private listeners = new Set<() => void>();
  private snap: CropSnapshot | null = null;

  constructor(deps: CropQueueDeps) {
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
    const keep: PendingCrop[] = [];
    for (const p of loaded) {
      const at = Date.parse(p.sent_at ?? p.created_at);
      if (p.state === 'sent' && !Number.isNaN(at) && now - at > CROP_SENT_KEEP_MS) {
        await this.d.store.remove(p.client_crop_id);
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

  snapshot(): CropSnapshot {
    if (!this.snap) {
      this.snap = {
        saves: this.items.map((p) => ({ ...p, crops: p.crops.map((c) => ({ ...c })) })),
        online: this.online, paused: this.paused, next_retry_at: this.nextRetryAt,
      };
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
   * "Save crops". Checked like the server checks (timeline.cropsProblem) against the recording length the phone knows.
   * Replaces every earlier save of the recording that has not started sending (the newest list wins on the server
   * too: the latest save is the current one).
   */
  async add(input: {
    case_id: string; task_id: string; recording_id: string; crops: readonly Crop[]; total_ms: number; item_ids?: ReadonlySet<string> | null;
  }): Promise<AddCropResult> {
    const problem = cropsProblem([...input.crops], input.total_ms, input.item_ids ?? null);
    if (problem) return { ok: false, error: problem.text };
    const stale = this.items.filter((p) => p.recording_id === input.recording_id && p.state !== 'sending' && p.state !== 'sent');
    for (const p of stale) await this.d.store.remove(p.client_crop_id);
    const p: PendingCrop = {
      client_crop_id: this.d.uuid(), case_id: input.case_id, task_id: input.task_id, recording_id: input.recording_id,
      crops: cropsForServer(input.crops), created_at: this.d.now().toISOString(),
      state: this.d.partsPending(input.recording_id) ? 'waiting' : 'queued',
      attempts: 0, last_attempt_at: null, last_error: null, held_text: null, crop_id: null, due_at: null, sent_at: null,
    };
    await this.d.store.put(p);
    this.items = [...this.items.filter((x) => !stale.includes(x)), p];
    this.changed();
    this.kick();
    return { ok: true, save: { ...p, crops: p.crops.map((c) => ({ ...c })) } };
  }

  /** "Remove" on a save that was not sent (never while sending). */
  async remove(clientCropId: string): Promise<boolean> {
    const p = this.items.find((x) => x.client_crop_id === clientCropId);
    if (!p || p.state === 'sending') return false;
    this.items = this.items.filter((x) => x !== p);
    await this.d.store.remove(clientCropId);
    this.changed();
    return true;
  }

  /** A thread fetch read these saves from the server (recording_crops.client_crop_id): no longer needed here. */
  async confirm(clientCropIds: ReadonlySet<string>): Promise<void> {
    const gone = this.items.filter((p) => p.state === 'sent' && clientCropIds.has(p.client_crop_id));
    if (gone.length === 0) return;
    this.items = this.items.filter((p) => !gone.includes(p));
    for (const p of gone) await this.d.store.remove(p.client_crop_id);
    this.changed();
  }

  /** The outbox changed: saves waiting for parts go once the parts are stored. */
  async partsChanged(): Promise<void> {
    let moved = false;
    for (const p of this.items) {
      if (p.state === 'waiting' && !this.d.partsPending(p.recording_id)) {
        p.state = 'queued';
        await this.d.store.put(p);
        moved = true;
      }
    }
    if (moved) {
      this.changed();
      this.kick();
    }
  }

  /** Retry pressed / connection back: backoff reset, waiting saves re-checked. */
  async sendNow(): Promise<void> {
    this.paused = false;
    this.resetBackoff();
    await this.partsChanged();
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
      if (this.d.partsPending(p.recording_id)) {
        p.state = 'waiting';
        await this.d.store.put(p);
        this.changed();
        continue;
      }
      p.state = 'sending';
      p.attempts += 1;
      p.last_attempt_at = this.d.now().toISOString();
      await this.d.store.put(p);
      this.changed();
      try {
        const r = await this.d.server.setCrops({ recording_id: p.recording_id, crops: p.crops, client_crop_id: p.client_crop_id });
        p.state = 'sent';
        p.crop_id = r.crop_id;
        p.due_at = r.due_at;
        p.sent_at = this.d.now().toISOString();
        p.last_error = null;
        this.failures = 0;
        await this.d.store.put(p);
        this.changed();
      } catch (e) {
        const err = e instanceof ServerError ? e : new ServerError('transient', 'client', String(e));
        p.last_error = `${err.kind}:${err.code}`;
        if (err.kind === 'rejected' || err.kind === 'window_closed') {
          // parts not all on the server yet: wait for them while the outbox still has some, else it is for good
          if (CROP_WAIT_CODES.has(err.code) && this.d.partsPending(p.recording_id)) {
            p.state = 'waiting';
          } else {
            p.state = 'held';
            p.held_text = heldText(err.code, err.message);
            this.d.log(`crop save ${p.client_crop_id} held: ${err.code}`);
          }
          await this.d.store.put(p);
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
