// The picture of a video on the phone (crop screen, video recording bubble, video file sheet).
//
// Layers, back to front, in a black box of fixed height (the whole frame is shown, never cropped, so portrait and
// landscape clips both fit without the layout jumping):
//   1. the native PlayerVideoView: the app's one player draws the playing video here (only into the view of whoever
//      owns the player, `active`);
//   2. a still frame of the exact moment at the playhead (src/recording/stills) whenever the video is not moving:
//      before Play, after a seek, a tap on the timeline, Start here / End here, a crop edge moved by ±1 s;
//   3. before this place ever played (`stills="mine"`), the thread's poster frame instead (no download of the video
//      just to open a sheet).
// The still hides as soon as the live picture moves, so a stale frame on the surface is never seen.
import { requireNativeView } from 'expo';
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { ActivityIndicator, Image, StyleSheet, View, type ViewProps } from 'react-native';
import { usePlayer } from '../../recording/hooks';
import type { PlayerPart } from '../../recording/player';
import { pictureAvailable } from '../../recording/playerNative';
import { getStills } from '../../recording/runtime';
import { stillRequest, type Still } from '../../recording/stills';
import type { ThreadFile } from '../../thread/model';
import { radius } from '../../theme';
import { useImageUri } from '../thread/useImageUri';

const NativePicture: ComponentType<ViewProps & { active: boolean }> | null = pictureAvailable
  ? requireNativeView<ViewProps & { active: boolean }>('ToyamRecorder', 'PlayerVideoView')
  : null;

/** Debounce before a frame is made: a run of ±1 s taps makes one frame, of the last tap. */
const STILL_DELAY_MS = 150;

/**
 * The still frame at `ms` on the parts' timeline when one exists for exactly that moment (else null). New frames are
 * made only while `fetch` is true; one made earlier for the same moment is still returned.
 */
export function useStill(parts: readonly PlayerPart[], ms: number, fetch: boolean): { still: Still | null; busy: boolean } {
  const stills = getStills();
  const get = useRef(stills?.latest() ?? null);
  const req = stillRequest(parts, ms);
  const key = req?.key ?? null;
  const [shown, setShown] = useState<{ key: string; still: Still } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!stills || !req || !key || !get.current) return;
    const hit = stills.peek(req);
    if (hit) { setShown({ key, still: hit }); return; }
    if (!fetch) return;
    let live = true;
    const t = setTimeout(() => {
      setBusy(true);
      void get.current!(req).then((s) => {
        if (!live) return;
        setBusy(false);
        if (s) setShown({ key, still: s });
      }, () => { if (live) setBusy(false); });
    }, STILL_DELAY_MS);
    return () => { live = false; clearTimeout(t); setBusy(false); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names the part file and the moment
  }, [key, fetch, stills]);

  return { still: shown && shown.key === key ? shown.still : null, busy: fetch && busy };
}

export function VideoPicture({ parts, owner, positionMs, height, stills = 'mine', poster, online = true, label = 'Video picture' }: {
  parts: readonly PlayerPart[];
  /** The player owner of this place ("crop", "rec:<id>", "file:<key>"). */
  owner: string;
  /** The moment to show when the video is not moving (the playhead). */
  positionMs: number;
  height: number;
  /** "always": frames at the playhead even before this place played (crop screen); "mine": only once it played. */
  stills?: 'always' | 'mine';
  /** The thread file whose poster frame shows before this place played. */
  poster?: ThreadFile | null;
  online?: boolean;
  label?: string;
}) {
  const { snapshot } = usePlayer();
  const mine = snapshot.owner === owner;
  const playing = mine && snapshot.playing;

  // live = the native picture is moving (the position advanced since Play / a seek): the still can go
  const live = !!NativePicture && playing && snapshot.moving && !snapshot.loading;

  const want = stills === 'always' || mine;
  const { still, busy } = useStill(parts, positionMs, want && !playing);
  const showPoster = !live && !still && !mine && !!poster;

  return (
    <View
      accessible accessibilityRole="image" accessibilityLabel={label}
      style={{ height, borderRadius: radius.card, overflow: 'hidden', backgroundColor: '#000' }}
    >
      {NativePicture ? <NativePicture active={mine} style={StyleSheet.absoluteFill} /> : null}
      {!live && still ? <Image source={{ uri: still.uri }} resizeMode="contain" style={StyleSheet.absoluteFill} /> : null}
      {showPoster && poster ? <Poster file={poster} online={online} /> : null}
      {busy || (playing && snapshot.loading) ? (
        <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]} pointerEvents="none">
          <ActivityIndicator color="#fff" />
        </View>
      ) : null}
    </View>
  );
}

function Poster({ file, online }: { file: ThreadFile; online: boolean }) {
  const img = useImageUri(file, 'thumb', online);
  if (!img.uri) return null;
  return <Image source={{ uri: img.uri }} resizeMode="contain" onError={img.onError} style={StyleSheet.absoluteFill} />;
}

/** A small frame of one moment (a crop's start or end on the crop screen). */
export function MomentFrame({ parts, ms, size = 64, label }: { parts: readonly PlayerPart[]; ms: number; size?: number; label: string }) {
  const { still, busy } = useStill(parts, ms, true);
  return (
    <View
      accessible accessibilityRole="image" accessibilityLabel={label}
      style={{ width: size, height: size, borderRadius: 6, overflow: 'hidden', backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' }}
    >
      {still ? <Image source={{ uri: still.uri }} resizeMode="contain" style={StyleSheet.absoluteFill} /> : null}
      {busy && !still ? <ActivityIndicator color="#fff" size="small" /> : null}
    </View>
  );
}
