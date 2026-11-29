// Small pieces of the case screen until the shared design-system ones are in (see README-ux "Design system").
import { useEffect, useState } from 'react';
import { Animated, Easing, Text, View } from 'react-native';
import { colors, motion, radius, size, space, tones, typo } from '../../theme';
import type { ChipTone } from '../../ui-logic/caseScreen';
import { useReducedMotion } from '../motion';

const chipTone = { info: tones.info, warning: tones.needs, danger: tones.late, success: tones.done } as const;

/** Status chip: 28 dp, radius 8, label + colour (never colour alone). */
export function StatusChip({ text, tone }: { text: string; tone: ChipTone }) {
  const t = chipTone[tone];
  return (
    <View style={{ minHeight: size.chip, borderRadius: radius.chip, paddingHorizontal: space.sm, justifyContent: 'center', backgroundColor: t.bg }}>
      <Text style={[typo.chip, { color: t.fg }]}>{text}</Text>
    </View>
  );
}

/** 8 dp track; the fill animates (instant with reduce motion). */
export function ProgressTrack({ fraction, color }: { fraction: number; color: string }) {
  const still = useReducedMotion();
  const [w] = useState(() => new Animated.Value(fraction));
  useEffect(() => {
    Animated.timing(w, { toValue: fraction, duration: still ? 0 : motion.duration.slow, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [fraction, still, w]);
  const width = w.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.track, overflow: 'hidden' }}>
      <Animated.View style={{ height: 8, borderRadius: 4, width, backgroundColor: color }} />
    </View>
  );
}
