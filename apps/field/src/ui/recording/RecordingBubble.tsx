// D86: one bubble per recording in the thread (the parts' rows grouped, src/recording/group).
//
// Question it answers: "what did I record, and is it through / cropped?" One white card on the operator's side:
//   (▶)  Audio recording                      play the whole recording (parts in sequence), or pause
//        7:45 · 8 parts        2:13 / 7:45 while it plays
//   ▓▓▓▓░░░░▓▓▓░░  timeline: crops in blue, playhead
//   ▶ Driver statement            1:27     one row per crop (plays that crop) once cropped
//   Rest erased on 12/12 14:05             crop status (info / needs / late)
//   [Crop]                                  only while the task is open and the crops are not final
// A video recording shows its picture above the title once it is played from this bubble (whole or a crop), and keeps
// it while paused there; another bubble or screen taking the player folds it away (the thread stays compact).
//   21:18 · Sending 3 of 8 parts 🕓          meta line like every own message
// Long-press: Delete recording (D80, every part), once all parts are on the server.
import { memo } from 'react';
import { Text, View } from 'react-native';
import type { RecordingView } from '../../recording/group';
import { usePlayer } from '../../recording/hooks';
import type { PlayerPart } from '../../recording/player';
import { clock, cropLength, cropTitle } from '../../recording/timeline';
import { clockTime } from '../../thread/days';
import { rowMeta, type ThreadRow } from '../../thread/model';
import { cropStatusLine, positionText, recordingMeta, recordingTitle } from '../../ui-logic/recording';
import { colors, radius, space, tones, typo } from '../../theme';
import { Button, PressableScale } from '../ux';
import { PlayButton, PlayGlyph, TimelineBar } from './PlayerBits';
import { VideoPicture } from './VideoPicture';

export const playerParts = (v: RecordingView): PlayerPart[] =>
  v.parts.map((p) => ({ part: p.part, duration_ms: p.duration_ms, local: p.local, evidence_id: p.evidence_id }));

export const RecordingBubble = memo(function RecordingBubble({ row, view, now, online, showLabel, canCrop, onCrop, onLongPress, onRetry }: {
  row: ThreadRow;
  view: RecordingView;
  now: Date;
  online: boolean;
  showLabel: boolean;
  canCrop: boolean;
  onCrop: (view: RecordingView) => void;
  /** Delete recording (asks first); undefined = not offered. */
  onLongPress?: (view: RecordingView) => void;
  onRetry: () => void;
}) {
  const { player, snapshot } = usePlayer();
  const owner = `rec:${view.id}`;
  const mine = player?.owns(owner) ?? false;
  const crops = view.crops ?? [];
  const status = cropStatusLine(view, online);
  const meta = rowMeta(row);
  const playingRange = mine ? snapshot.range : null;

  const toggleWhole = () => {
    if (!player) return;
    if (mine && snapshot.playing && !snapshot.range) player.pause();
    else if (mine && !snapshot.range && snapshot.position_ms > 0 && snapshot.position_ms < snapshot.total_ms) void player.resume();
    else void player.play(owner, playerParts(view), 0, null);
  };
  const toggleCrop = (i: number) => {
    if (!player) return;
    const c = crops[i]!;
    const same = mine && playingRange?.start_ms === c.start_ms && playingRange?.end_ms === c.end_ms;
    if (same && snapshot.playing) player.pause();
    else void player.play(owner, playerParts(view), c.start_ms, c.end_ms);
  };

  const card = (
    <View style={{
      alignSelf: 'flex-end', width: '84%', marginHorizontal: space.md, marginTop: space.sm, padding: space.md, gap: space.sm,
      backgroundColor: colors.card, borderRadius: radius.card, borderWidth: 1, borderColor: colors.border, borderBottomRightRadius: 4,
    }}>
      {view.kind === 'video' && mine ? (
        <VideoPicture
          parts={playerParts(view)} owner={owner} positionMs={snapshot.position_ms} height={200} online={online}
          label={`Video of the recording at ${clock(snapshot.position_ms)}`}
        />
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        {player && crops.length === 0 ? (
          <PlayButton
            playing={mine && snapshot.playing && !snapshot.range} loading={mine && snapshot.loading && !snapshot.range}
            onPress={toggleWhole} label={mine && snapshot.playing ? 'Pause recording' : 'Play recording'}
          />
        ) : null}
        <View style={{ flex: 1 }}>
          <Text style={typo.bodyStrong}>{recordingTitle(view)}</Text>
          <Text style={[typo.meta, { fontVariant: ['tabular-nums'] }]} accessibilityLiveRegion={mine ? 'polite' : 'none'}>
            {mine && !snapshot.range && (snapshot.playing || snapshot.position_ms > 0) ? positionText(snapshot.position_ms, view.total_ms) : recordingMeta(view)}
          </Text>
        </View>
      </View>
      {view.parts.length > 0 ? (
        <TimelineBar total={view.total_ms} crops={crops} position={mine ? snapshot.position_ms : null} height={6} />
      ) : null}
      {crops.map((c, i) => {
        const active = mine && playingRange?.start_ms === c.start_ms && playingRange?.end_ms === c.end_ms;
        return (
          <PressableScale
            key={`${c.start_ms}-${c.end_ms}`} onPress={() => toggleCrop(i)} disabled={!player} scaleTo={0.98}
            accessibilityRole="button" accessibilityLabel={`${active && snapshot.playing ? 'Pause' : 'Play'} ${cropTitle(c, i)}, ${clock(cropLength(c))}`}
            style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space.md, borderTopWidth: 1, borderTopColor: colors.border }}
          >
            {player ? (
              <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: colors.actionTint, alignItems: 'center', justifyContent: 'center' }}>
                <PlayGlyph playing={active && snapshot.playing} size={28} color={colors.action} />
              </View>
            ) : null}
            <Text style={[typo.body, { flex: 1 }]} numberOfLines={1}>{cropTitle(c, i)}</Text>
            <Text style={[typo.meta, { fontVariant: ['tabular-nums'] }]}>
              {active && (snapshot.playing || snapshot.position_ms > c.start_ms) ? `${clock(snapshot.position_ms - c.start_ms)} / ` : ''}{clock(cropLength(c))}
            </Text>
          </PressableScale>
        );
      })}
      {mine && snapshot.problem ? <Text style={[typo.secondary, { color: tones.late.fg }]}>{snapshot.problem}</Text> : null}
      {status ? (
        <View style={{ alignSelf: 'flex-start', borderRadius: radius.chip, paddingHorizontal: space.sm, paddingVertical: 4, backgroundColor: tones[status.tone].bg }}>
          <Text style={[typo.secondary, { color: tones[status.tone].fg }]} accessibilityLiveRegion="polite">{status.text}</Text>
        </View>
      ) : null}
      {row.status ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm }}>
          <View style={{ flexShrink: 1, borderRadius: radius.chip, paddingHorizontal: space.sm, paddingVertical: 4, backgroundColor: tones.needs.bg }}>
            <Text style={[typo.secondary, { color: tones.needs.fg }]}>{row.status}</Text>
          </View>
          {row.retry ? <Button label="Retry" variant="secondary" small onPress={onRetry} accessibilityLabel="Retry sending now" /> : null}
        </View>
      ) : null}
      {canCrop ? (
        <Button
          label={crops.length > 0 ? 'Change crops' : 'Crop'} variant="secondary" small onPress={() => onCrop(view)}
          accessibilityHint="Choose the parts of this recording to keep"
        />
      ) : null}
    </View>
  );

  return (
    <View>
      {onLongPress ? (
        <PressableScale onLongPress={() => onLongPress(view)} scaleTo={1} accessibilityHint="Long-press to delete the recording">
          {card}
        </PressableScale>
      ) : card}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', columnGap: 6, marginTop: 4, marginHorizontal: space.md }}>
        <Text style={[typo.meta, { fontSize: 13 }]}>{clockTime(row.at, now)}</Text>
        {showLabel && meta.label ? <Text style={[typo.meta, { fontSize: 13, fontWeight: meta.blue ? '700' : '400' }]}>{meta.label}</Text> : null}
        {meta.tick ? <Text style={{ fontSize: 14, fontWeight: '700', color: meta.blue ? colors.action : colors.text3 }}>{meta.tick}</Text> : null}
      </View>
    </View>
  );
});
