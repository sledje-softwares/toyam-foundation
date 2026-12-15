// Native adapter for background recording (thin, untested here — decisions live in ./session, orchestration in
// ./controller). The native module is the local Expo module `modules/toyam-recorder` (a foreground service running
// MediaRecorder + Camera2). Missing module (Expo Go, web, an older build) = `recorderEngine` is null and the record
// screen shows "needs the latest app", exactly like the camera when its permission is off.
import { requireOptionalNativeModule } from 'expo';
import { File, Paths } from 'expo-file-system';
import { sha256OfFile } from '../capture/hash';
import { nativeDigest } from '../capture/prepare';
import { adoptIntoSandbox, removeSandboxFile } from '../outbox/transport';
import type { RecorderEngine, RecorderIo, RecorderStatus, StartOptions } from './controller';
import type { RawSegment } from './session';
import type { ShortcutTarget } from './shortcut';

interface Subscription {
  remove(): void;
}

interface ToyamRecorderNative {
  start(opts: StartOptions): Promise<{ sessionId: string }>;
  stop(): Promise<void>;
  isRecording(): boolean;
  setTorch(on: boolean): void;
  status(): RecorderStatus & { caseId?: string | null; taskId?: string | null; label?: string | null };
  setShortcut(caseId: string | null, taskId: string | null, label: string | null, openUrl: string | null): Promise<void>;
  shortcutParts(): Promise<string[]>;
  ackShortcutPart(name: string): Promise<void>;
  clearShortcut(): Promise<void>;
  uploadsDone(): void;
  addListener(event: 'onStarted', cb: (s: RecorderStatus) => void): Subscription;
  addListener(event: 'onSegment', cb: (s: RawSegment) => void): Subscription;
  addListener(event: 'onStopped', cb: (e: { sessionId: string; reason: string }) => void): Subscription;
  addListener(event: 'onError', cb: (e: { code: string; message: string }) => void): Subscription;
}

const native = requireOptionalNativeModule<ToyamRecorderNative>('ToyamRecorder');

/** Cache folder the service writes clips into (then moved into the outbox sandbox by `recorderIo.adopt`). */
export const RECORDER_OUTPUT_DIR = new File(Paths.cache, 'toyam-recorder').uri;

export const recorderEngine: RecorderEngine | null = native
  ? {
      start: (opts) => native.start(opts),
      stop: () => native.stop(),
      isRecording: () => native.isRecording(),
      status: () => native.status(),
      onStarted: (cb) => {
        const sub = native.addListener('onStarted', cb);
        return () => sub.remove();
      },
      onSegment: (cb) => {
        const sub = native.addListener('onSegment', cb);
        return () => sub.remove();
      },
      onStopped: (cb) => {
        const sub = native.addListener('onStopped', cb);
        return () => sub.remove();
      },
      onError: (cb) => {
        const sub = native.addListener('onError', cb);
        return () => sub.remove();
      },
    }
  : null;

/** D91: Video / Audio on the "On duty" notification (RecorderShortcut.kt); wired in ./shortcutRuntime. */
export const shortcutNative = native
  ? {
      target: (): ShortcutTarget | null => {
        const s = native.status();
        return s.caseId && s.taskId ? { caseId: s.caseId, taskId: s.taskId, label: s.label ?? '' } : null;
      },
      setTarget: (t: ShortcutTarget | null, openUrl: string) => native.setShortcut(t?.caseId ?? null, t?.taskId ?? null, t?.label ?? null, openUrl),
      parts: () => native.shortcutParts(),
      ack: (name: string) => native.ackShortcutPart(name),
      clear: () => native.clearShortcut(),
      uploadsDone: () => native.uploadsDone(),
    }
  : null;

/** Light for a video recording: set before start or while it runs; the service turns it off at the end. */
export const setRecorderTorch = (on: boolean): void => { native?.setTorch(on); };

/** Clip bytes IO backed by expo-file-system; the cache clip is moved into the sandbox (never copied: no second copy). */
export const recorderIo: RecorderIo = {
  adopt: (cacheUri, name) => adoptIntoSandbox(cacheUri, name, true),
  sha256: (uri) => sha256OfFile(uri, nativeDigest),
  fileSize: async (uri) => new File(uri).size,
  remove: (uri) => removeSandboxFile(uri),
};
