// Presentational pieces for the offline experience. Text comes from src/ui-logic/offline.ts.
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { colors, s } from '../theme';
import type { Tone } from '../ui-logic/offline';
import { BottomSheet } from './BottomSheet';
import type { HapticKind } from './haptics';
import { PressableScale } from './motion';

export const amber = { bg: colors.warningBg, border: colors.warningBorder, text: colors.warningText };

/** offline / warning = amber (as before), error = red, info = blue, success = green. */
export type BannerKind = 'offline' | 'warning' | 'error' | 'info' | 'success';

const bannerColors: Record<BannerKind, { bg: string; border: string; text: string }> = {
  offline: amber,
  warning: amber,
  error: { bg: colors.errorBg, border: colors.errorBorder, text: colors.errorText },
  info: { bg: colors.infoBg, border: colors.infoBorder, text: colors.infoText },
  success: { bg: colors.successBg, border: colors.successBorder, text: colors.successText },
};

const toneColor = (t: Tone) => (t === 'amber' ? '#8a5a00' : colors.muted);

export function Bar({ text, tone, onPress }: { text: string; tone: Tone; onPress?: () => void }) {
  const warm = tone === 'amber';
  return (
    <Pressable
      onPress={onPress} accessibilityRole="button" accessibilityLabel={text}
      style={{
        minHeight: 56, paddingHorizontal: 16, justifyContent: 'center',
        backgroundColor: warm ? amber.bg : colors.card, borderBottomWidth: 1, borderBottomColor: warm ? amber.border : colors.border,
      }}
    >
      <Text style={{ fontSize: 17, fontWeight: '600', color: warm ? amber.text : colors.text }}>{text}</Text>
    </Pressable>
  );
}

/**
 * Inline banner at the top of a screen or above a form. `kind` default "warning" (the amber offline look).
 * Screen readers hear it when it appears (live region).
 */
export function Banner({ title, text, action, onAction, onClose, closeLabel = 'OK', kind = 'warning' }: {
  title?: string; text: string; action?: string; onAction?: () => void; onClose?: () => void;
  closeLabel?: string; kind?: BannerKind;
}) {
  const c = bannerColors[kind];
  return (
    <View
      accessibilityLiveRegion={kind === 'error' ? 'assertive' : 'polite'}
      style={{ backgroundColor: c.bg, borderBottomWidth: 1, borderBottomColor: c.border, padding: 16, gap: 8 }}
    >
      {title ? <Text style={{ fontSize: 17, fontWeight: '700', color: c.text }}>{title}</Text> : null}
      <Text style={{ fontSize: 16, lineHeight: 22, color: c.text }}>{text}</Text>
      {action || onClose ? (
        <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap' }}>
          {action ? <Btn label={action} onPress={onAction} compact /> : null}
          {onClose ? <Btn label={closeLabel} onPress={onClose} compact secondary /> : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Standard button: 56 dp tall, press feedback (scale + ripple), optional haptic.
 * `secondary` = outlined; `tone="danger"` = red (destructive); `busy` shows a spinner and blocks presses.
 */
export function Btn({ label, onPress, secondary, compact, tone, disabled, busy, haptic, accessibilityLabel }: {
  label: string; onPress?: () => void; secondary?: boolean; compact?: boolean;
  tone?: 'danger'; disabled?: boolean; busy?: boolean; haptic?: HapticKind | false; accessibilityLabel?: string;
}) {
  const danger = tone === 'danger';
  const fill = secondary ? colors.card : danger ? colors.error : colors.primary;
  const fg = secondary ? (danger ? colors.error : colors.text) : colors.onPrimary;
  return (
    <PressableScale
      onPress={busy ? undefined : onPress} disabled={disabled} haptic={haptic}
      accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      ripple={secondary ? true : colors.rippleOnPrimary}
      style={{
        minHeight: 56, borderRadius: 10, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center',
        backgroundColor: fill, borderWidth: 1, borderColor: secondary ? (danger ? colors.errorBorder : colors.border) : fill,
        flex: compact ? undefined : 1, flexDirection: 'row', gap: 10,
      }}
    >
      {busy ? <ActivityIndicator color={fg} /> : null}
      <Text style={{ fontSize: 18, fontWeight: '700', color: fg }}>{label}</Text>
    </PressableScale>
  );
}

export function Fresh({ text, tone }: { text: string; tone: Tone }) {
  return <Text style={{ fontSize: 14, color: toneColor(tone), marginTop: 4 }}>{text}</Text>;
}

/** Bottom sheet (animated, Back closes, keyboard-aware). Thin wrapper over BottomSheet, kept for existing callers. */
export function Sheet({ visible, onClose, children, title }: { visible: boolean; onClose: () => void; children: ReactNode; title?: string }) {
  return <BottomSheet visible={visible} onClose={onClose} title={title}>{children}</BottomSheet>;
}

export function ClockSheet({ view, onSend, onOutbox, onClose }: {
  view: { title: string; body: string; reason?: string | null; lastTry: string; primary: string; secondary: string } | null;
  onSend: () => void; onOutbox: () => void; onClose: () => void;
}) {
  return (
    <Sheet visible={view !== null} onClose={onClose}>
      {view ? (
        <View style={{ gap: 12 }}>
          <Text style={s.title}>{view.title}</Text>
          <Text style={s.text}>{view.body}</Text>
          {view.reason ? <Text style={[s.text, { color: '#8a5a00', fontWeight: '600' }]}>{view.reason}</Text> : null}
          <Text style={[s.muted, { fontWeight: '600' }]}>{view.lastTry}</Text>
          <View style={{ gap: 12, marginTop: 8 }}>
            <Btn label={view.primary} onPress={onSend} />
            <Btn label={view.secondary} onPress={onOutbox} secondary />
          </View>
        </View>
      ) : null}
    </Sheet>
  );
}
