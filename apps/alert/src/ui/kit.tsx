// The small kit of Toyam Alert (design brief in README.md): Card, Button, Chip, SectionLabel, StatusMark, Screen.
// No icon set: text and two drawn marks (✓ / !) only, always next to words.
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, radius, size, space, tones, typo, type Tone } from './theme';

export function Card({ children, style, tone }: { children?: ReactNode; style?: StyleProp<ViewStyle>; tone?: Tone }) {
  const t = tone ? tones[tone] : null;
  return (
    <View
      style={[{
        backgroundColor: t ? t.bg : colors.card, borderRadius: radius.card, borderWidth: 1,
        borderColor: t ? t.border : colors.border, padding: space.lg,
      }, style]}
    >
      {children}
    </View>
  );
}

export function SectionLabel({ children, style }: { children: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ minHeight: 24, justifyContent: 'center', marginBottom: space.sm }, style]}>
      <Text style={typo.label} accessibilityRole="header">{children}</Text>
    </View>
  );
}

export type ButtonVariant = 'primary' | 'secondary' | 'quiet';
export type ButtonTone = 'action' | 'sos' | 'onSos' | 'done';

const toneColor: Record<ButtonTone, { bg: string; pressed: string; fg: string }> = {
  action: { bg: colors.action, pressed: colors.actionPressed, fg: colors.onAction },
  sos: { bg: colors.sos, pressed: colors.sosPressed, fg: colors.onSos },
  /** white button on the red header */
  onSos: { bg: colors.card, pressed: '#F2F4F7', fg: colors.sos },
  done: { bg: tones.done.fg, pressed: '#05603A', fg: '#FFFFFF' },
};

export function Button({ label, onPress, variant = 'primary', tone = 'action', big, busy, disabled, compact, style, accessibilityHint }: {
  label: string; onPress?: () => void; variant?: ButtonVariant; tone?: ButtonTone; big?: boolean; busy?: boolean;
  disabled?: boolean; compact?: boolean; style?: StyleProp<ViewStyle>; accessibilityHint?: string;
}) {
  const c = toneColor[tone];
  const primary = variant === 'primary';
  const quiet = variant === 'quiet';
  const fg = primary ? c.fg : c.bg;
  const off = disabled || busy;
  return (
    <Pressable
      onPress={off ? undefined : onPress}
      accessibilityRole="button" accessibilityLabel={label} accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      android_ripple={{ color: primary ? 'rgba(255,255,255,0.28)' : 'rgba(29,78,216,0.16)' }}
      style={({ pressed }) => [{
        minHeight: big ? size.big : primary ? size.primary : size.secondary,
        borderRadius: radius.button,
        paddingHorizontal: quiet ? space.md : space.xl,
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
        backgroundColor: primary ? (pressed ? c.pressed : c.bg) : quiet ? 'transparent' : colors.card,
        borderWidth: variant === 'secondary' ? 1.5 : 0, borderColor: c.bg,
        alignSelf: compact || quiet ? 'flex-start' : 'stretch',
        opacity: disabled ? 0.5 : 1,
      }, style]}
    >
      {busy ? <ActivityIndicator color={fg} /> : null}
      <Text style={[big ? typo.bigButton : typo.button, { color: fg, textAlign: 'center', flexShrink: 1 }]} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

export function Chip({ label, tone = 'info' }: { label: string; tone?: Tone }) {
  const t = tones[tone];
  return (
    <View
      accessible accessibilityLabel={label}
      style={{
        alignSelf: 'flex-start', minHeight: 28, paddingHorizontal: space.sm + 2, borderRadius: radius.chip,
        backgroundColor: t.bg, borderWidth: 1, borderColor: t.border, justifyContent: 'center',
      }}
    >
      <Text style={[typo.chip, { color: t.fg }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

/** Round mark beside a status title: ✓ (done), ! (problem / needs), drawn as text in a filled circle. */
export function StatusMark({ tone }: { tone: 'done' | 'late' | 'needs' }) {
  const t = tones[tone];
  return (
    <View
      importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
      style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: t.fg, alignItems: 'center', justifyContent: 'center' }}
    >
      <Text style={{ color: '#FFFFFF', fontSize: 17, lineHeight: 20, fontWeight: '800' }}>{tone === 'done' ? '✓' : '!'}</Text>
    </View>
  );
}

/** "⋮" menu button, 48 dp */
export function MoreButton({ onPress, label = 'More' }: { onPress: () => void; label?: string }) {
  return (
    <Pressable
      onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      android_ripple={{ color: 'rgba(16,24,40,0.12)', borderless: true }}
      style={{ width: size.touch, height: size.touch, alignItems: 'center', justifyContent: 'center' }}
    >
      <Text style={{ fontSize: 24, lineHeight: 26, fontWeight: '700', color: colors.text }}>⋮</Text>
    </Pressable>
  );
}

export function Centered({ children }: { children?: ReactNode }) {
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.screen }}>{children}</View>;
}

export function Loading() {
  return <Centered><ActivityIndicator size="large" color={colors.action} /></Centered>;
}
