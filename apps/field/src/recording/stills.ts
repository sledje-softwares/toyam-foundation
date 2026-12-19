// Still frames for the player picture (pure + injected, tested in stills.test.ts).
//
// The picture of a video comes from two places: while the app's player plays, the native PlayerVideoView shows the
// live picture; whenever it is stopped (before Play, paused, after a seek or a crop edge moved by ±1 s) a still frame
// of the exact moment is shown instead (toyam-media `frame` with `exact`). Stills do not depend on how a phone's
// MediaPlayer draws while paused, and they work for the crop edges, which the player is not at.
//
// A moment on a recording's timeline is a part and an offset in it (`stillRequest`); the part plays from its local file
// (outbox / kept part) or through a short evidence-view link (cached a few minutes). Frames are cached by part and
// tenth of a second (`STILL_CACHE` of them; evicted files are deleted). `latest()` drops answers to older requests, so
// fast ±1 s taps end on the frame of the last tap.
import { locate, placeParts } from './timeline';
import type { PlayerPart } from './player';

export interface Still {
  uri: string;
  width: number;
  height: number;
}

export interface StillRequest {
  /** Cache key: the part's source and the offset to the tenth of a second. */
  key: string;
  local: string | null;
  evidence_id: string | null;
  offset_ms: number;
}

export interface StillDeps {
  /** One upright JPEG of the frame at `atMs` in `uri` (file:// or https), long edge ≤ `maxEdge`. */
  grab(uri: string, atMs: number, maxEdge: number): Promise<Still>;
  /** Short evidence-view link of a server file, null when offline / refused. */
  link(evidenceId: string): Promise<string | null>;
  /** Delete a frame file the cache let go of. */
  remove(uri: string): void;
  now?: () => number;
}

export const STILL_CACHE = 24;
export const STILL_EDGE = 720;
/** evidence-view links live 300 s; reuse one for 4 minutes. */
export const LINK_TTL_MS = 240_000;
/** A frame a little inside the end: the last frame of a part / crop, not the first of the next. */
export const END_INSET_MS = 50;

/** Which part and where in it shows the moment `ms` of the timeline; null when there is nothing to show from. */
export function stillRequest(parts: readonly PlayerPart[], ms: number): StillRequest | null {
  const placed = placeParts(parts);
  const at = locate(placed, ms);
  if (!at) return null;
  const p = placed[at.index]!;
  if (!p.local && !p.evidence_id) return null;
  const max = p.duration_ms > END_INSET_MS ? p.duration_ms - END_INSET_MS : 0;
  const offset = Math.max(0, Math.min(max, Math.round(at.offset_ms)));
  const src = p.local ?? `ev:${p.evidence_id}`;
  return { key: `${src}@${Math.round(offset / 100)}`, local: p.local, evidence_id: p.evidence_id, offset_ms: offset };
}

export class StillFrames {
  private d: Required<StillDeps>;
  private cache = new Map<string, Still>();
  private inflight = new Map<string, Promise<Still | null>>();
  private links = new Map<string, { url: string; at: number }>();

  constructor(deps: StillDeps) {
    this.d = { now: () => Date.now(), ...deps };
  }

  /** The cached frame for a request, if any (no work). */
  peek(req: StillRequest): Still | null {
    return this.cache.get(req.key) ?? null;
  }

  /** The frame for a request: cached, already being made, or made now. Null when it cannot be made. */
  get(req: StillRequest, maxEdge = STILL_EDGE): Promise<Still | null> {
    const hit = this.cache.get(req.key);
    if (hit) {
      this.cache.delete(req.key);
      this.cache.set(req.key, hit); // most recently used last
      return Promise.resolve(hit);
    }
    const running = this.inflight.get(req.key);
    if (running) return running;
    const p = this.make(req, maxEdge).finally(() => this.inflight.delete(req.key));
    this.inflight.set(req.key, p);
    return p;
  }

  /** A getter for one place on screen: only the answer to its newest request comes back, older ones give null. */
  latest(): (req: StillRequest, maxEdge?: number) => Promise<Still | null> {
    let n = 0;
    return async (req, maxEdge) => {
      const mine = ++n;
      const s = await this.get(req, maxEdge);
      return mine === n ? s : null;
    };
  }

  clear(): void {
    for (const s of this.cache.values()) this.safeRemove(s.uri);
    this.cache.clear();
    this.links.clear();
  }

  private async make(req: StillRequest, maxEdge: number): Promise<Still | null> {
    const uri = req.local ?? (req.evidence_id ? await this.link(req.evidence_id) : null);
    if (!uri) return null;
    let still: Still;
    try {
      still = await this.d.grab(uri, req.offset_ms, maxEdge);
    } catch {
      // a stale link: forget it, the next request fetches a new one
      if (!req.local && req.evidence_id) this.links.delete(req.evidence_id);
      return null;
    }
    this.cache.set(req.key, still);
    while (this.cache.size > STILL_CACHE) {
      const [oldKey, old] = this.cache.entries().next().value as [string, Still];
      this.cache.delete(oldKey);
      this.safeRemove(old.uri);
    }
    return still;
  }

  private async link(evidenceId: string): Promise<string | null> {
    const now = this.d.now();
    const had = this.links.get(evidenceId);
    if (had && now - had.at < LINK_TTL_MS) return had.url;
    const url = await this.d.link(evidenceId);
    if (url) this.links.set(evidenceId, { url, at: now });
    else this.links.delete(evidenceId);
    return url;
  }

  private safeRemove(uri: string): void {
    try {
      this.d.remove(uri);
    } catch {
      // the cache folder is cleaned by the system too
    }
  }
}
