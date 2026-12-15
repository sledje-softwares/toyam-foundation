// The camera screen's mode slider: Photo · Video · Audio (pure decisions and texts, tested in cameraModes.test.ts).
// Video and audio are D86 recordings (src/recorder): parts are queued by themselves while recording goes on.

export type CameraMode = 'photo' | 'video' | 'audio';

/** In slider order. Without the recorder in this build only photos are offered (and no slider is shown). */
export const cameraModes = (recorder: boolean): CameraMode[] => (recorder ? ['photo', 'video', 'audio'] : ['photo']);

export const MODE_LABEL: Record<CameraMode, string> = { photo: 'Photo', video: 'Video', audio: 'Audio' };

/** The next (1) or previous (-1) mode; stays at the ends. */
export function shiftMode(modes: CameraMode[], mode: CameraMode, step: 1 | -1): CameraMode {
  return modes[modes.indexOf(mode) + step] ?? mode;
}

const SWIPE_DP = 48;

/** A sideways swipe over the picture: left = next mode, right = previous; anything short or mostly vertical is none. */
export function swipeStep(dx: number, dy: number): 1 | -1 | null {
  if (Math.abs(dx) < SWIPE_DP || Math.abs(dx) < Math.abs(dy) * 2) return null;
  return dx < 0 ? 1 : -1;
}

/** Status line next to the item's name. `recordedHere`: something was recorded since the screen opened. */
export function captureLine(p: {
  mode: CameraMode; photos: number; saving: boolean; recording: boolean; starting: boolean; recordedHere: boolean; parts: number; online: boolean;
}): string {
  if (p.starting) return 'Starting…';
  if (p.recording || (p.mode !== 'photo' && p.recordedHere)) {
    const parts = `${p.parts} ${p.parts === 1 ? 'part' : 'parts'} queued`;
    if (p.recording && p.parts === 0) return 'Recording';
    return `${parts}${p.online ? '' : ' · will send when online'}`;
  }
  if (p.photos > 0) return `${p.photos} ${p.photos === 1 ? 'photo' : 'photos'}${p.saving ? ' · saving…' : ''}`;
  return p.mode === 'photo' ? 'No photos yet' : 'Not recording';
}
