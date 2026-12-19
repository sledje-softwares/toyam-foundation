// Player for one video file (a clip from the gallery or shared from another app, a crop cut from a recording), at the
// top of its file sheet (tap the video tile in the thread).
//
// Question it answers: "is this the clip I meant to send?". Picture (poster frame until played), then one row:
//   (▶)  ▓▓▓▓░░░░░░░░░░░░   0:12 / 1:23
// Tap the timeline to jump there (it starts playing when nothing was playing). Plays the phone's own file while the
// message is still on the phone, else streams it through a short evidence-view link (needs a connection). Closing the
// sheet stops it.
import { useEffect, useMemo } from 'react';
import { Text, View } from 'react-native';
import { usePlayer } from '../../recording/hooks';
import type { PlayerPart } from '../../recording/player';
import { clock } from '../../recording/timeline';
import type { ThreadFile } from '../../thread/model';
import { colors, space, tones, typo } from '../../theme';
import { PlayButton, TimelineBar } from './PlayerBits';
import { VideoPicture } from './VideoPicture';

export function VideoFilePlayer({ file, online, height }: { file: ThreadFile; online: boolean; height: number }) {
  const { player, snapshot } = usePlayer();
  const owner = `file:${file.key}`;
  const mine = snapshot.owner === owner;
  const local = file.local?.original ?? null;
  const parts = useMemo<PlayerPart[]>(
    () => [{ part: 1, duration_ms: file.durationMs ?? 0, local, evidence_id: file.evidenceId }],
    [file.durationMs, local, file.evidenceId],
  );
  useEffect(() => () => { player?.stop(owner); }, [player, owner]);

  if (!player) return null;
  const total = mine ? snapshot.total_ms : file.durationMs ?? 0;
  const position = mine ? snapshot.position_ms : 0;
  const playing = mine && snapshot.playing;
  const playable = !!local || (!!file.evidenceId && online) || mine;

  const toggle = () => {
    if (playing) player.pause();
    else if (mine && position > 0 && position < total - 50) void player.resume();
    else void player.play(owner, parts, 0, null);
  };
  const seek = (ms: number) => {
    if (mine) void player.seek(ms);
    else void player.play(owner, parts, ms, null);
  };

  return (
    <View style={{ gap: space.sm, paddingHorizontal: 16, paddingBottom: space.sm }}>
      <VideoPicture parts={parts} owner={owner} positionMs={position} height={height} poster={file} online={online} label={`Video at ${clock(position)}`} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <PlayButton
          playing={playing} loading={mine && snapshot.loading} onPress={toggle} disabled={!playable && !mine}
          label={playing ? 'Pause video' : 'Play video'}
        />
        <TimelineBar total={total} crops={[]} position={position} onSeek={playable && total > 0 ? seek : undefined} height={6} style={{ flex: 1 }} />
        <Text style={[typo.meta, { fontVariant: ['tabular-nums'], minWidth: 72, textAlign: 'right' }]} accessibilityLabel={`At ${clock(position)} of ${clock(total)}`}>
          {total > 0 ? `${clock(position)} / ${clock(total)}` : clock(position)}
        </Text>
      </View>
      {mine && snapshot.problem ? <Text style={[typo.secondary, { color: tones.late.fg }]}>{snapshot.problem}</Text> : null}
      {!playable && !mine ? (
        <Text style={[typo.secondary, { color: colors.text3 }]}>Connect to the internet to play this video.</Text>
      ) : null}
    </View>
  );
}
