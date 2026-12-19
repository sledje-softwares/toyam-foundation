// D86: plays a recording's parts one after the other as one timeline, or a range of it (a crop). One player for the
// whole app (one Android MediaPlayer, modules/toyam-recorder): whoever starts playing owns it (`owner`), and the
// previous owner's bubble stops showing progress. The native engine and the part sources are injected, so the
// sequencing (which part, where in it, when to switch, when a range ends) runs under vitest (player.test.ts).
import { locate, placeParts, type TimelinePart } from './timeline';

export interface PlayerEngine {
  /** Open one file (file:// or https) and get ready to play; resolves with its real length. */
  load(uri: string): Promise<{ duration_ms: number }>;
  play(): void;
  pause(): void;
  seek(ms: number): Promise<void>;
  /** Position in the loaded file (ms). */
  position(): number;
  release(): void;
  /** The loaded file played to its end. Returns an unsubscribe. */
  onEnded(cb: () => void): () => void;
}

export interface PlayerPart extends TimelinePart {
  /** Local file of the part (outbox sandbox or retained folder), or null. */
  local: string | null;
  /** Server evidence id (to stream through evidence-view when there is no local file), or null. */
  evidence_id: string | null;
}

export interface PlayerSnapshot {
  /** Who is playing (e.g. "rec:<id>" for a bubble, "crop" for the crop screen); null = nothing loaded. */
  owner: string | null;
  playing: boolean;
  /** Playing and the position has advanced since the last start / seek / part switch: a video's picture is live. */
  moving: boolean;
  /** Loading a part (local open or link fetch). */
  loading: boolean;
  position_ms: number;
  total_ms: number;
  /** Range being played (a crop), else null = to the end. */
  range: { start_ms: number; end_ms: number } | null;
  /** The last thing that went wrong, for one line under the player; cleared by the next play. */
  problem: string | null;
}

export const PLAYER_TEXT = {
  needsConnection: 'This part is not on the phone. Connect to the internet to play it.',
  cannotPlay: 'This part could not be played.',
} as const;

export interface SequencePlayerDeps {
  engine: PlayerEngine;
  /** A short link to stream a server part (evidence-view), null when offline / refused. */
  link: (evidenceId: string) => Promise<string | null>;
  /** Poll timer for the position (returns a cancel). */
  every?: (ms: number, fn: () => void) => () => void;
}

const IDLE: PlayerSnapshot = { owner: null, playing: false, moving: false, loading: false, position_ms: 0, total_ms: 0, range: null, problem: null };

export class SequencePlayer {
  private d: Required<SequencePlayerDeps>;
  private parts: (PlayerPart & { start_ms: number })[] = [];
  private index = -1;
  /** Bumped on every open / seek / stop, so a slow load from an earlier request is dropped. */
  private gen = 0;
  private cancelPoll: (() => void) | null = null;
  private offEnded: (() => void) | null = null;
  private snap: PlayerSnapshot = IDLE;
  /** Timeline position the engine last started playing from (for `moving`). */
  private playFrom = 0;
  private listeners = new Set<() => void>();

  constructor(deps: SequencePlayerDeps) {
    this.d = {
      every: (ms, fn) => {
        const t = setInterval(fn, ms);
        return () => clearInterval(t);
      },
      ...deps,
    };
    this.offEnded = this.d.engine.onEnded(() => { void this.partEnded(); });
  }

  snapshot(): PlayerSnapshot {
    return this.snap;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Is `owner` the one shown as playing / loaded. */
  owns(owner: string): boolean {
    return this.snap.owner === owner;
  }

  /**
   * Play `parts` (any order; placed by part number) from `fromMs`, until `untilMs` (a crop's end) or the end. A new
   * owner takes the player over from the previous one.
   */
  async play(owner: string, parts: readonly PlayerPart[], fromMs = 0, untilMs: number | null = null): Promise<void> {
    const placed = placeParts(parts);
    const total = placed.reduce((n, p) => n + p.duration_ms, 0);
    this.parts = placed;
    this.index = -1;
    const range = untilMs !== null ? { start_ms: Math.max(0, fromMs), end_ms: Math.min(total, untilMs) } : null;
    this.set({ owner, playing: false, moving: false, loading: true, position_ms: Math.max(0, fromMs), total_ms: total, range, problem: null });
    await this.goTo(Math.max(0, fromMs), true);
  }

  /** Resume (same owner) from where it paused; at the end (or the range end), from the start (of the range). */
  async resume(): Promise<void> {
    if (this.snap.owner === null || this.parts.length === 0) return;
    const end = this.snap.range?.end_ms ?? this.snap.total_ms;
    const from = this.snap.position_ms >= end - 50 ? this.snap.range?.start_ms ?? 0 : this.snap.position_ms;
    this.set({ problem: null, loading: true });
    await this.goTo(from, true);
  }

  pause(): void {
    if (!this.snap.playing) return;
    this.gen++;
    this.stopPoll();
    try {
      this.d.engine.pause();
    } catch {
      // nothing to pause
    }
    this.set({ playing: false, moving: false, loading: false, position_ms: this.readPosition() });
  }

  /** Jump to `ms` on the timeline (keeps playing when playing, else just moves the playhead). */
  async seek(ms: number): Promise<void> {
    if (this.snap.owner === null) return;
    const t = Math.max(0, Math.min(this.snap.total_ms, ms));
    if (this.snap.playing) {
      this.set({ loading: true, moving: false });
      await this.goTo(t, true);
    } else {
      this.gen++;
      this.set({ position_ms: t });
    }
  }

  /** The owner goes away (screen closed): stop and release the file. */
  stop(owner?: string): void {
    if (owner !== undefined && this.snap.owner !== owner) return;
    this.gen++;
    this.stopPoll();
    try {
      this.d.engine.release();
    } catch {
      // already released
    }
    this.index = -1;
    this.parts = [];
    this.set(IDLE);
  }

  dispose(): void {
    this.stop();
    this.offEnded?.();
    this.offEnded = null;
  }

  // ------------------------------------------------------------------ internals

  private async goTo(ms: number, andPlay: boolean): Promise<void> {
    const gen = ++this.gen;
    this.stopPoll();
    let at = locate(this.parts, ms);
    if (!at) {
      this.set({ loading: false, playing: false });
      return;
    }
    const part = this.parts[at.index]!;
    if (at.index !== this.index) {
      try {
        this.d.engine.pause();
      } catch {
        // nothing loaded yet
      }
      const uri = part.local ?? (part.evidence_id ? await this.d.link(part.evidence_id) : null);
      if (gen !== this.gen) return;
      if (!uri) {
        this.set({ loading: false, playing: false, position_ms: ms, problem: PLAYER_TEXT.needsConnection });
        return;
      }
      let loaded: { duration_ms: number };
      try {
        loaded = await this.d.engine.load(uri);
      } catch {
        if (gen !== this.gen) return;
        this.index = -1;
        this.set({ loading: false, playing: false, position_ms: ms, problem: PLAYER_TEXT.cannotPlay });
        return;
      }
      if (gen !== this.gen) return;
      this.index = at.index;
      // a file whose length was not known (a video picked before D74 kept its length): take the loaded file's
      if (part.duration_ms <= 0 && loaded.duration_ms > 0) {
        this.learnDuration(at.index, loaded.duration_ms);
        at = { index: at.index, offset_ms: Math.max(0, Math.min(loaded.duration_ms, ms - part.start_ms)) };
      }
    }
    try {
      await this.d.engine.seek(at.offset_ms);
    } catch {
      // play from where it is
    }
    if (gen !== this.gen) return;
    if (andPlay) {
      this.d.engine.play();
      this.playFrom = ms;
      this.set({ playing: true, moving: false, loading: false, position_ms: ms });
      this.cancelPoll = this.d.every(250, () => this.poll());
    } else {
      this.set({ loading: false, position_ms: ms });
    }
  }

  private readPosition(): number {
    const part = this.parts[this.index];
    if (!part) return this.snap.position_ms;
    let pos = 0;
    try {
      pos = this.d.engine.position();
    } catch {
      return this.snap.position_ms;
    }
    return part.start_ms + Math.max(0, Math.min(part.duration_ms, Number.isFinite(pos) ? pos : 0));
  }

  private poll(): void {
    if (!this.snap.playing) return;
    const pos = this.readPosition();
    const end = this.snap.range?.end_ms ?? null;
    if (end !== null && pos >= end) {
      this.pause();
      this.set({ position_ms: end });
      return;
    }
    const moving = this.snap.moving || Math.abs(pos - this.playFrom) >= 100;
    if (pos !== this.snap.position_ms || moving !== this.snap.moving) this.set({ position_ms: pos, moving });
  }

  /** The engine reached the end of the current part: the next one, or the end of the recording. */
  private async partEnded(): Promise<void> {
    if (!this.snap.playing) return;
    const part = this.parts[this.index];
    if (!part) return;
    const next = part.start_ms + part.duration_ms;
    const end = this.snap.range?.end_ms ?? this.snap.total_ms;
    if (this.index >= this.parts.length - 1 || next >= end) {
      this.gen++;
      this.stopPoll();
      this.set({ playing: false, moving: false, loading: false, position_ms: Math.min(end, next) });
      return;
    }
    this.set({ loading: true, moving: false, position_ms: next });
    await this.goTo(next, true);
  }

  private learnDuration(index: number, durationMs: number): void {
    let start = 0;
    this.parts = this.parts.map((p, i) => {
      const next = { ...p, start_ms: start, duration_ms: i === index ? durationMs : p.duration_ms };
      start += Math.max(0, next.duration_ms);
      return next;
    });
    this.set({ total_ms: start });
  }

  private stopPoll(): void {
    this.cancelPoll?.();
    this.cancelPoll = null;
  }

  private set(patch: Partial<PlayerSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l();
  }
}
