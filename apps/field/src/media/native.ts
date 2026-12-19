// Native adapter for videos (D74; thin, untested here — the decisions are in ../capture/video.ts). The module is the
// local Expo module `modules/toyam-media` (androidx.media3 Transformer + MediaMetadataRetriever). Missing module
// (Expo Go, web, an older build) = videos are sent as picked, as before D74 (300 MB cap, no frame, no `media`).
import { requireOptionalNativeModule } from 'expo';
import { File, Paths } from 'expo-file-system';
import { sha256OfFile } from '../capture/hash';
import type { TranscodeOptions, VideoEngine, VideoProbe } from '../capture/video';
import { adoptIntoSandbox, freeDiskBytes, OUTBOX_DIR } from '../outbox/transport';

interface RawProbe {
  durationMs?: number | null; width?: number | null; height?: number | null; rotation?: number | null; bitrate?: number | null;
  containerMime?: string | null; videoMime?: string | null; audioMime?: string | null; frameRate?: number | null; date?: string | null;
}

interface ToyamMediaNative {
  probe(uri: string): Promise<RawProbe>;
  transcode(id: string, input: string, output: string, options: TranscodeOptions): Promise<null>;
  /** 0..1 while compressing, -1 when unknown. */
  progress(id: string): number;
  cancel(id: string): void;
  frame(uri: string, output: string, options: { atMs: number; maxEdge: number; quality: number; exact?: boolean }): Promise<{ uri: string; width: number; height: number }>;
}

const native = requireOptionalNativeModule<ToyamMediaNative>('ToyamMedia');

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const digest = (uri: string): Promise<string> => new File(uri).digest('SHA-256');
let seq = 0;

/** Our own temp files (cache) and outbox files only. */
function removeOwn(uri: string): void {
  if (!uri.startsWith(Paths.cache.uri) && !uri.startsWith(OUTBOX_DIR)) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // cleaned by the system / the next wipe
  }
}

/** Folder of the player's still frames (src/recording/stills.ts); wiped with the cache. */
const STILLS_DIR = 'toyam-stills';

/**
 * The frame at exactly `atMs` (not the nearest keyframe) as a JPEG, for the player picture and the crop edges.
 * Null when this build has no media module. An app built before this option gets the nearest keyframe instead.
 */
export const grabStill: ((uri: string, atMs: number, maxEdge: number) => Promise<{ uri: string; width: number; height: number }>) | null = native
  ? (uri, atMs, maxEdge) => {
      const out = new File(Paths.cache, STILLS_DIR, `still-${Date.now()}-${++seq}.jpg`).uri;
      return native.frame(uri, out, { atMs: Math.max(0, Math.round(atMs)), maxEdge, quality: 80, exact: true });
    }
  : null;

export function removeStill(uri: string): void {
  removeOwn(uri);
}

export const videoEngine: VideoEngine | null = native
  ? {
      async probe(uri): Promise<VideoProbe> {
        const r = await native.probe(uri);
        return {
          durationMs: num(r.durationMs), width: num(r.width), height: num(r.height), rotation: num(r.rotation) ?? 0,
          bitrate: num(r.bitrate), containerMime: str(r.containerMime), videoMime: str(r.videoMime), audioMime: str(r.audioMime),
          frameRate: num(r.frameRate), date: str(r.date),
        };
      },
      async transcode(uri, outUri, options, onProgress) {
        const id = `t${Date.now()}-${++seq}`;
        const timer = setInterval(() => {
          try {
            const p = native.progress(id);
            if (p >= 0) onProgress(Math.min(1, p));
          } catch {
            // progress is a nicety
          }
        }, 500);
        try {
          await native.transcode(id, uri, outUri, options);
          onProgress(1);
        } finally {
          clearInterval(timer);
        }
      },
      async frame(uri, atMs, maxEdge, quality) {
        const out = new File(Paths.cache, 'toyam-media', `frame-${Date.now()}-${++seq}.jpg`).uri;
        return native.frame(uri, out, { atMs, maxEdge, quality: Math.round(quality * 100) });
      },
      sha256: (uri) => sha256OfFile(uri, digest),
      fileSize: async (uri) => new File(uri).size,
      freeBytes: freeDiskBytes,
      adopt: adoptIntoSandbox,
      sandboxUri: (name) => `${OUTBOX_DIR}${name}`,
      async remove(uri) {
        removeOwn(uri);
      },
    }
  : null;
