// Presentational pieces for the offline experience. Text comes from src/ui-logic/offline.ts.
// Look: docs/16 "Visual system" (src/theme.ts tokens, src/ui/kit.tsx pieces).
import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { colors, hairline, size, space, tones, typo } from '../theme';
import type { Tone } from '../ui-logic/offline';
import { BottomSheet } from './BottomSheet';
import type { HapticKind } from './haptics';
import { Icon, type IconName } from './Icon';
import { Button } from './kit';

/** @deprecated use `tones.needs` from src/theme.ts */
export const amber = { bg: tones.needs.bg, border: tones.needs.border, text: tones.needs.fg };

/** offline / warning = amber, error = red, info = grey, success = green. */
export type BannerKind = 'offline' | 'warning' | 'error' | 'info' | 'success';

const bannerLook: Record<BannerKind, { c: { fg: string; bg: string; border: string }; icon: IconName }> = {
  offline: { c: tones.needs, icon: 'wifi-off' },
  warning: { c: tones.needs, icon: 'alert' },
  error: { c: tones.late, icon: 'alert' },
  info: { c: tones.info, icon: 'alert' },
  success: { c: tones.done, icon: 'check' },
};

const toneColor = (t: Tone) => (t === 'amber' ? tones.needs.fg : colors.text3);

/** Full-width status bar under the app bar (offline / sending). Tap → Outbox. */
export function Bar({ text, tone, onPress }: { text: string; tone: Tone; onPress?: () => void }) {
  const warm = tone === 'amber';
  const c = warm ? tones.needs : tones.info;
  return (
    <Pressable
      onPress={onPress} accessibilityRole="button" accessibilityLabel={text}
      android_ripple={{ color: colors.ripple }}
      style={{
        minHeight: size.touch, paddingHorizontal: space.gutter, flexDirection: 'row', alignItems: 'center', gap: space.sm,
        backgroundColor: c.bg, borderBottomWidth: 1, borderBottomColor: c.border,
      }}
    >
      <Icon name={warm ? 'wifi-off' : 'upload'} size={size.iconSmall} color={c.fg} />
      <Text style={[typo.secondary, { flex: 1, fontWeight: '600', color: c.fg }]} numberOfLines={2}>{text}</Text>
      {onPress ? <Icon name="chevron-right" size={size.iconSmall} color={c.fg} /> : null}
    </Pressable>
  );
}

/**
 * Inline banner at the top of a screen or above a form. `kind` default "warning" (amber).
 * Screen readers hear it when it appears (live region).
 */
export function Banner({ title, text, action, onAction, onClose, closeLabel = 'OK', kind = 'warning' }: {
  title?: string; text: string; action?: string; onAction?: () => void; onClose?: () => void;
  closeLabel?: string; kind?: BannerKind;
}) {
  const { c, icon } = bannerLook[kind];
  return (
    <View
      accessibilityLiveRegion={kind === 'error' ? 'assertive' : 'polite'}
      style={{
        backgroundColor: c.bg, borderBottomWidth: 1, borderBottomColor: c.border,
        paddingHorizontal: space.gutter, paddingVertical: space.md, flexDirection: 'row', gap: space.md,
      }}
    >
      <Icon name={icon} size={size.iconSmall} color={c.fg} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, gap: space.sm }}>
        <View style={{ gap: 2 }}>
          {title ? <Text style={[typo.bodyStrong, { color: c.fg }]}>{title}</Text> : null}
          <Text style={[typo.secondary, { color: title ? colors.text : c.fg, fontWeight: title ? '400' : '600' }]}>{text}</Text>
        </View>
        {action || onClose ? (
          <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap', marginLeft: -space.md }}>
            {action ? <Button label={action} onPress={onAction} variant="quiet" tone={kind === 'error' ? 'danger' : undefined} /> : null}
            {onClose ? <Button label={closeLabel} onPress={onClose} variant="quiet" /> : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Legacy button, same props as before, drawn with `Button`: primary (blue, 52 dp) or `secondary` (blue outline, 48 dp);
 * `tone="danger"` = red; `busy` shows a spinner and blocks presses; `hint` = accessibility hint.
 * Without `compact` it takes `flex: 1` as before. New code: `Button` from src/ui/kit.tsx.
 */
export function Btn({ label, onPress, secondary, compact, tone, disabled, busy, haptic, accessibilityLabel, hint, icon }: {
  label: string; onPress?: () => void; secondary?: boolean; compact?: boolean;
  tone?: 'danger'; disabled?: boolean; busy?: boolean; haptic?: HapticKind | false; accessibilityLabel?: string;
  hint?: string; icon?: IconName;
}) {
  return (
    <Button
      label={label} onPress={onPress} variant={secondary ? 'secondary' : 'primary'} tone={tone} disabled={disabled}
      busy={busy} haptic={haptic} accessibilityLabel={accessibilityLabel} accessibilityHint={hint} icon={icon}
      compact={compact} flex={!compact}
    />
  );
}

export function Fresh({ text, tone }: { text: string; tone: Tone }) {
  return <Text style={[typo.meta, { fontSize: 13, lineHeight: 18, color: toneColor(tone), marginTop: 2 }]}>{text}</Text>;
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
    <Sheet visible={view !== null} onClose={onClose} title={view?.title}>
      {view ? (
        <View style={{ gap: space.md }}>
          <Text style={typo.body}>{view.body}</Text>
          {view.reason ? (
            <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
              <Icon name="alert" size={size.iconSmall} color={tones.needs.fg} />
              <Text style={[typo.bodyStrong, { flex: 1, color: tones.needs.fg }]}>{view.reason}</Text>
            </View>
          ) : null}
          <Text style={typo.meta}>{view.lastTry}</Text>
          <View style={{ gap: space.md, marginTop: space.sm, paddingTop: space.md, borderTopWidth: hairline, borderTopColor: colors.border }}>
            <Button label={view.primary} onPress={onSend} icon="upload" />
            <Button label={view.secondary} onPress={onOutbox} variant="secondary" />
          </View>
        </View>
      ) : null}
    </Sheet>
  );
}
