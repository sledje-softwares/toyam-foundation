// Native adapter for D86 playback (thin, untested): the MediaPlayer of the local module modules/toyam-recorder.
// Null when the module is missing (Expo Go, web, an app built before D86): the recording bubble and crop screen
// then say the app needs an update to play recordings.
import { requireOptionalNativeModule } from 'expo';
import type { PlayerEngine } from './player';

interface Subscription { remove(): void }

interface PlayerNative {
  playerLoad(uri: string): Promise<{ durationMs: number }>;
  playerPlay(): void;
  playerPause(): void;
  playerSeek(ms: number): Promise<null>;
  playerPosition(): number;
  playerRelease(): void;
  /** Present when this build has the PlayerVideoView (the picture of a playing video). */
  playerPicture?(): boolean;
  addListener(event: 'onPlayerEnded', cb: () => void): Subscription;
}

const native = requireOptionalNativeModule<PlayerNative>('ToyamRecorder');
const hasPlayer = !!native && typeof native.playerLoad === 'function';

/** This build can show the picture of a playing video (else a video plays its sound under a still frame). */
export const pictureAvailable = hasPlayer && typeof native!.playerPicture === 'function';

export const playerEngine: PlayerEngine | null = hasPlayer
  ? {
      load: async (uri) => ({ duration_ms: Number((await native!.playerLoad(uri)).durationMs) || 0 }),
      play: () => native!.playerPlay(),
      pause: () => native!.playerPause(),
      seek: async (ms) => { await native!.playerSeek(Math.max(0, Math.round(ms))); },
      position: () => Number(native!.playerPosition()) || 0,
      release: () => native!.playerRelease(),
      onEnded: (cb) => {
        const sub = native!.addListener('onPlayerEnded', cb);
        return () => sub.remove();
      },
    }
  : null;
