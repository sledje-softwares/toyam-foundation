// Orchestrator: drives a recording session. Subscribes to the native service's clip events, moves each finished clip
// into the outbox sandbox, hashes it, drops empty / oversized clips, and queues the rest — one clip per outbox
// message, in order, while recording keeps going. The engine, IO and enqueue are injected, so this runs under vitest
// with fakes (the real wiring is ./useRecorder). Nothing here touches React.
import type { NewItem } from '../outbox/types';
import {
  encoderSettings, isUuid, RECORDER_TEXT, segmentSizeProblem, usableSegment, type EncoderSettings, type RawSegment, type RecordMode,
} from './session';
import { buildSegmentFile, buildSegmentItem, segmentSandboxName, type SegmentContext } from './segment';

/** Clip bytes IO (thin native adapter in production). */
export interface RecorderIo {
  /** Move the cache clip into the outbox sandbox under `name`; returns its sandbox file:// URI. */
  adopt(cacheUri: string, name: string): Promise<string>;
  /** SHA-256 (lower-case hex) of the sandbox file. */
  sha256(uri: string): Promise<string>;
  fileSize(uri: string): Promise<number>;
  /** Best-effort delete of a sandbox file we decided not to keep. */
  remove(uri: string): Promise<void>;
}

export interface StartOptions extends EncoderSettings {
  /** Foreground-service notification (always visible while recording; Android requires it). */
  notifTitle: string;
  notifBody: string;
  /** Cache folder the service writes clips into. */
  outputDir: string;
}

/** What the service is doing; `shortcut` = started from the "On duty" notification (D91). */
export interface RecorderStatus {
  recording: boolean;
  video: boolean;
  sessionId: string;
  startedAtMs: number;
  shortcut: boolean;
}

export interface RecorderEngine {
  start(opts: StartOptions): Promise<{ sessionId: string }>;
  stop(): Promise<void>;
  isRecording(): boolean;
  /** One finished clip. Returns an unsubscribe. */
  onSegment(cb: (s: RawSegment) => void): () => void;
  /** The service stopped (user, or on its own: low storage, camera lost, battery saver). */
  onStopped(cb: (e: { sessionId: string; reason: string }) => void): () => void;
  onError(cb: (e: { code: string; message: string }) => void): () => void;
  status?(): RecorderStatus;
  /** A recording was started from the notification. */
  onStarted?(cb: (s: RecorderStatus) => void): () => void;
}

export interface RecorderDeps {
  engine: RecorderEngine;
  io: RecorderIo;
  enqueue: (item: NewItem) => Promise<void>;
  uuid: () => string;
  /** Cache folder the service writes clips into (passed to the engine). */
  outputDir: string;
  notify: (mode: RecordMode) => { title: string; body: string };
  onChange?: () => void;
  log?: (m: string) => void;
}

export interface RecorderSnapshot {
  recording: boolean;
  mode: RecordMode | null;
  sessionId: string | null;
  /** Device clock (ms) when the session started; for the elapsed label. */
  startedAtMs: number | null;
  /** Clips queued on the outbox so far this session. */
  queued: number;
  /** Clips the service wrote but that were dropped (empty or over the cap). */
  dropped: number;
  /** Last user-facing problem (oversized clip, service stopped early, start failed); cleared on a new start. */
  problem: string | null;
}

export class RecorderController {
  private d: Required<Omit<RecorderDeps, 'onChange' | 'log'>> & { onChange: () => void; log: (m: string) => void };
  private subs: (() => void)[] = [];
  private listeners = new Set<() => void>();
  private ctx: SegmentContext | null = null;
  /** D86: the recording's UUID (the service's session id when it is one) and the next part number. */
  private recordingId: string | null = null;
  private nextPart = 1;
  private chain: Promise<void> = Promise.resolve();
  private snap: RecorderSnapshot = { recording: false, mode: null, sessionId: null, startedAtMs: null, queued: 0, dropped: 0, problem: null };

  constructor(deps: RecorderDeps) {
    this.d = { onChange: () => {}, log: () => {}, ...deps };
    this.subs.push(
      this.d.engine.onSegment((s) => this.onSegment(s)),
      this.d.engine.onStopped((e) => this.onStopped(e)),
      this.d.engine.onError((e) => this.onError(e)),
    );
    if (this.d.engine.onStarted) this.subs.push(this.d.engine.onStarted((s) => this.follow(s)));
    const running = this.d.engine.status?.();
    if (running) this.follow(running);
  }

  snapshot(): RecorderSnapshot {
    return this.snap;
  }

  /** React / UI binding: called on every snapshot change. Returns an unsubscribe. */
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Resolves once every clip received so far has been queued or dropped (for tests and a clean unmount). */
  idle(): Promise<void> {
    return this.chain;
  }

  /** Start a session. `segmentMs` left out uses the default clip length. Rejects if the service refuses (permissions). */
  async start(mode: RecordMode, ctx: SegmentContext, segmentMs?: number): Promise<void> {
    if (this.snap.recording) return;
    this.ctx = ctx;
    const n = this.d.notify(mode);
    const opts = { ...encoderSettings(mode, segmentMs), notifTitle: n.title, notifBody: n.body, outputDir: this.d.outputDir };
    this.set({ recording: true, mode, sessionId: null, startedAtMs: Date.now(), queued: 0, dropped: 0, problem: null });
    try {
      const { sessionId } = await this.d.engine.start(opts);
      // every part carries the recording's UUID (D86); the native module makes one, an odd id is replaced here
      this.recordingId = isUuid(sessionId) ? sessionId.toLowerCase() : this.d.uuid();
      this.nextPart = 1;
      this.set({ sessionId: this.recordingId });
    } catch (e) {
      this.ctx = null;
      this.set({ recording: false, mode: null, startedAtMs: null, problem: RECORDER_TEXT.cannotStart });
      this.d.log(`recorder start: ${e instanceof Error ? e.message : String(e)}`);
      throw e;
    }
  }

  /**
   * Show (and let the app stop) a recording started from the notification. Its parts are not handled here: they wait on
   * disk with their case and go to the outbox through ./shortcut.
   */
  private follow(s: RecorderStatus): void {
    if (!s.recording || !s.shortcut || this.snap.recording) return;
    this.ctx = null;
    this.set({
      recording: true, mode: s.video ? 'video' : 'audio', sessionId: s.sessionId, startedAtMs: s.startedAtMs,
      queued: 0, dropped: 0, problem: null,
    });
  }

  /** Parts of a notification recording reached the outbox. */
  noteQueued(n: number): void {
    this.set({ queued: this.snap.queued + n });
  }

  /** Stop the session. The current clip is finalised and arrives as a last `onSegment`. */
  async stop(): Promise<void> {
    if (!this.snap.recording) return;
    try {
      await this.d.engine.stop();
    } catch (e) {
      this.d.log(`recorder stop: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Drop subscriptions (sign-out / unmount). Does not stop a running service — call stop() for that. */
  dispose(): void {
    for (const off of this.subs.splice(0)) off();
  }

  // ------------------------------------------------------------------ events

  private onSegment(raw: RawSegment): void {
    const ctx = this.ctx;
    const recordingId = this.recordingId;
    if (!ctx || !recordingId) return; // a stray clip after stop with no context
    // process clips one at a time, in order, so they queue in recording order
    this.chain = this.chain.then(() => this.process(raw, ctx, recordingId)).catch((e: unknown) => {
      this.d.log(`recorder clip ${raw.index}: ${e instanceof Error ? e.message : String(e)}`);
    });
  }

  private async process(raw: RawSegment, ctx: SegmentContext, recordingId: string): Promise<void> {
    let local: string | null = null;
    try {
      local = await this.d.io.adopt(raw.uri, segmentSandboxName(this.d.uuid(), raw));
      const size = await this.d.io.fileSize(local);
      if (!usableSegment(raw, size)) {
        await this.drop(local);
        this.set({ dropped: this.snap.dropped + 1 });
        return;
      }
      const problem = segmentSizeProblem(raw.mediaType, size);
      if (problem) {
        await this.drop(local);
        this.set({ dropped: this.snap.dropped + 1, problem });
        return;
      }
      const sha256 = await this.d.io.sha256(local);
      // the part number is taken only when the clip is really queued (no holes in 1..n, see SegmentPlace)
      const part = this.nextPart;
      const file = buildSegmentFile(raw, { localPath: local, sha256, sizeBytes: size }, ctx, { recordingId, part });
      await this.d.enqueue(buildSegmentItem(file, ctx));
      this.nextPart = part + 1;
      this.set({ queued: this.snap.queued + 1 });
    } catch (e) {
      if (local) await this.drop(local);
      throw e;
    }
  }

  private async drop(uri: string): Promise<void> {
    try {
      await this.d.io.remove(uri);
    } catch {
      // the next wipe clears it
    }
  }

  private onStopped(e: { sessionId: string; reason: string }): void {
    if (!this.snap.recording) return;
    this.ctx = null;
    // 'user' is a normal stop; anything else is the service giving up (and is worth telling the operator)
    this.set({ recording: false, mode: null, startedAtMs: null, ...(e.reason !== 'user' ? { problem: RECORDER_TEXT.stoppedEarly } : {}) });
  }

  private onError(e: { code: string; message: string }): void {
    this.d.log(`recorder error ${e.code}: ${e.message}`);
    if (this.snap.recording) this.set({ problem: RECORDER_TEXT.stoppedEarly });
  }

  private set(patch: Partial<RecorderSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const cb of this.listeners) cb();
    this.d.onChange();
  }
}
