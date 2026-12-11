// D86 player pieces shared by the recording bubble and the crop screen: the round play / pause button and the
// timeline bar (crops as blue blocks on a grey track, the playhead as a dark line). Drawn with Views (no icon font).
import { useRef } from 'react';
import { ActivityIndicator, View, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { colors, tones } from '../../theme';
import { PressableScale } from '../ux';
import type { Crop } from '../../recording/timeline';

export function PlayGlyph({ playing, size, color }: { playing: boolean; size: number; color: string }) {
  if (playing) {
    const w = Math.round(size * 0.14);
    return (
      <View style={{ flexDirection: 'row', gap: w }}>
        <View style={{ width: w, height: size * 0.42, backgroundColor: color, borderRadius: 1 }} />
        <View style={{ width: w, height: size * 0.42, backgroundColor: color, borderRadius: 1 }} />
      </View>
    );
  }
  return (
    <View style={{
      marginLeft: Math.round(size * 0.08), width: 0, height: 0,
      borderTopWidth: size * 0.22, borderBottomWidth: size * 0.22, borderLeftWidth: size * 0.34,
      borderTopColor: 'transparent', borderBottomColor: 'transparent', borderLeftColor: color,
    }} />
  );
}

/** Round play / pause button (filled action blue). `size` >= 48 for the touch target. */
export function PlayButton({ playing, loading, onPress, size = 48, label, disabled }: {
  playing: boolean; loading: boolean; onPress: () => void; size?: number; label: string; disabled?: boolean;
}) {
  return (
    <PressableScale
      onPress={onPress} disabled={disabled} haptic="light" scaleTo={0.94}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled, busy: loading }}
      style={{
        width: size, height: size, borderRadius: size / 2, backgroundColor: disabled ? colors.track : colors.action,
        alignItems: 'center', justifyContent: 'center',
      }}
    >
      {loading ? <ActivityIndicator color={colors.onAction} /> : <PlayGlyph playing={playing} size={size} color={disabled ? colors.text3 : colors.onAction} />}
    </PressableScale>
  );
}

/**
 * The recording's timeline: grey track, crops as blue blocks (the selected one darker), the mark being made as an
 * amber block, the playhead as a dark 2 dp line. Tap = seek (when `onSeek` is set). `height` >= 32 keeps it tappable.
 */
export function TimelineBar({ total, crops, selected, marking, position, onSeek, height = 12, style }: {
  total: number;
  crops: readonly Pick<Crop, 'start_ms' | 'end_ms'>[];
  selected?: number | null;
  marking?: { start_ms: number; end_ms: number } | null;
  position: number | null;
  onSeek?: (ms: number) => void;
  height?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const width = useRef(0);
  const pct = (ms: number) => `${total > 0 ? Math.max(0, Math.min(100, (ms / total) * 100)) : 0}%` as const;
  const bar = (
    <View style={{ height, borderRadius: 4, backgroundColor: colors.track, overflow: 'hidden' }}>
      {crops.map((c, i) => (
        <View
          key={`${c.start_ms}-${c.end_ms}`}
          style={{
            position: 'absolute', top: 0, bottom: 0, left: pct(c.start_ms),
            width: pct(Math.max(0, c.end_ms - c.start_ms)), backgroundColor: i === selected ? colors.actionPressed : colors.action,
            opacity: i === selected || selected === null || selected === undefined ? 1 : 0.6,
          }}
        />
      ))}
      {marking ? (
        <View style={{
          position: 'absolute', top: 0, bottom: 0, left: pct(Math.min(marking.start_ms, marking.end_ms)),
          width: pct(Math.abs(marking.end_ms - marking.start_ms)), backgroundColor: tones.needs.fg, opacity: 0.7,
        }} />
      ) : null}
      {position !== null ? (
        <View style={{ position: 'absolute', top: 0, bottom: 0, left: pct(position), width: 2, marginLeft: -1, backgroundColor: colors.text }} />
      ) : null}
    </View>
  );
  if (!onSeek) return <View style={style}>{bar}</View>;
  return (
    <View
      style={[{ paddingVertical: Math.max(0, (40 - height) / 2) }, style]}
      onLayout={(e) => { width.current = e.nativeEvent.layout.width; }}
      onStartShouldSetResponder={() => true}
      onResponderRelease={(e: GestureResponderEvent) => { if (width.current > 0) onSeek((e.nativeEvent.locationX / width.current) * total); }}
      accessibilityRole="adjustable" accessibilityLabel="Recording timeline"
      accessibilityHint="Tap a place to move there"
    >
      {bar}
    </View>
  );
}
