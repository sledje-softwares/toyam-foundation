// Native adapter for background recording (thin, untested here — decisions live in ./session, orchestration in
// ./controller). The native module is the local Expo module `modules/toyam-recorder` (a foreground service running
// MediaRecorder + Camera2). Missing module (Expo Go, web, an older build) = `recorderEngine` is null and the record
// screen shows "needs the latest app", exactly like the camera when its permission is off.
import { requireOptionalNativeModule } from 'expo';
import { File, Paths } from 'expo-file-system';
import { sha256OfFile } from '../capture/hash';
import { nativeDigest } from '../capture/prepare';
import { adoptIntoSandbox, removeSandboxFile } from '../outbox/transport';
import type { RecorderEngine, RecorderIo, StartOptions } from './controller';
import type { RawSegment } from './session';

interface Subscription {
  remove(): void;
}

interface ToyamRecorderNative {
  start(opts: StartOptions): Promise<{ sessionId: string }>;
  stop(): Promise<void>;
  isRecording(): boolean;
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

/** Clip bytes IO backed by expo-file-system; the cache clip is moved into the sandbox (never copied: no second copy). */
export const recorderIo: RecorderIo = {
  adopt: (cacheUri, name) => adoptIntoSandbox(cacheUri, name, true),
  sha256: (uri) => sha256OfFile(uri, nativeDigest),
  fileSize: async (uri) => new File(uri).size,
  remove: (uri) => removeSandboxFile(uri),
};
