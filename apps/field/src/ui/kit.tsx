// Design-system pieces (docs/16 "Visual system"; usage in src/ui/README-ux.md "Design system").
// Firm borders, no shadows; one emphasised element per area; colour always comes with a label.
import { Children, type ReactNode } from 'react';
import { ActivityIndicator, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, hairline, radius, size, space, tones, typo, type ColorTone, type StatusTone } from '../theme';
import { initials } from '../ui-logic/initials';
import type { ProgressSummaryView, ProgressTone } from '../ui-logic/progressSummary';
import type { StatusLineView } from '../ui-logic/statusLine';
import type { HapticKind } from './haptics';
import { Icon, type IconName } from './Icon';
import { PressableScale } from './motion';

// ------------------------------------------------------------------ Card

/** White card, 1 dp border, radius 14, padding 16. With `onPress` the whole card is one button (ripple, no scale). */
export function Card({ children, onPress, padded = true, style, accessibilityLabel, accessibilityHint, haptic }: {
  children?: ReactNode; onPress?: () => void; padded?: boolean; style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string; accessibilityHint?: string; haptic?: HapticKind | false;
}) {
  const base: ViewStyle = {
    backgroundColor: colors.card, borderRadius: radius.card, borderWidth: 1, borderColor: colors.border,
    padding: padded ? space.cardPad : 0, overflow: 'hidden',
  };
  if (!onPress) return <View style={[base, style]}>{children}</View>;
  return (
    <PressableScale
      onPress={onPress} scaleTo={1} haptic={haptic} accessibilityLabel={accessibilityLabel} accessibilityHint={accessibilityHint}
      style={[base, { minHeight: size.touch }, style]}
    >
      {children}
    </PressableScale>
  );
}

// ------------------------------------------------------------------ SectionLabel

/** "NEEDED", "DONE", "DETAILS": 13 sp uppercase label above a group. Optional item on the right (a count, a quiet button). */
export function SectionLabel({ children, right, style }: { children: string; right?: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', minHeight: 24, marginBottom: space.sm, gap: space.sm }, style]}>
      <Text style={[typo.label, { flex: 1 }]} accessibilityRole="header" numberOfLines={1}>{children}</Text>
      {right}
    </View>
  );
}

// ------------------------------------------------------------------ Chip

export type ChipTone = StatusTone | ColorTone | 'neutral';

const chipColors = (t: ChipTone) =>
  t === 'neutral' ? { fg: colors.text2, bg: colors.card, border: colors.border } : { ...tones[t], border: tones[t].bg };

/**
 * Status chip: 28 dp, radius 8, label always shown (never colour alone).
 * done = green, needs = amber, late = red, info = grey, blue = action tint, neutral = outlined.
 * `text` is an alias of `label` (either one).
 */
export function Chip({ label, text, tone = 'neutral', icon, style }: {
  label?: string; text?: string; tone?: ChipTone; icon?: IconName; style?: StyleProp<ViewStyle>;
}) {
  const c = chipColors(tone);
  const shown = label ?? text ?? '';
  return (
    <View
      accessible accessibilityRole="text" accessibilityLabel={shown}
      style={[{
        flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: space.xs, minHeight: size.chip,
        paddingHorizontal: space.sm + 2, borderRadius: radius.chip, backgroundColor: c.bg, borderWidth: 1, borderColor: c.border,
      }, style]}
    >
      {icon ? <Icon name={icon} size={14} color={c.fg} /> : null}
      <Text style={[typo.chip, { color: c.fg }]} numberOfLines={1}>{shown}</Text>
    </View>
  );
}

// ------------------------------------------------------------------ ProgressBar / ProgressSummary

export type ProgressBarTone = ProgressTone | 'info' | ColorTone;

const progressFill: Record<ProgressBarTone, string> = {
  done: tones.done.fg, needs: tones.needs.fg, neutral: tones.info.fg, info: colors.action,
  blue: colors.action, green: tones.done.fg, amber: tones.needs.fg, red: tones.late.fg, grey: tones.info.fg,
};

/**
 * Thin bar (6 dp) that grows to fill a row (flexGrow 1). `tone`: done green, needs amber, neutral grey, info blue
 * (colour names blue / green / amber / red / grey also work). `warn` = shorthand for tone "needs".
 */
export function ProgressBar({ fraction, tone = 'neutral', warn, height = 6, style }: {
  fraction: number; tone?: ProgressBarTone; warn?: boolean; height?: number; style?: StyleProp<ViewStyle>;
}) {
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  const fill = progressFill[warn ? 'needs' : tone];
  return (
    <View
      importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
      style={[{ flexGrow: 1, height, borderRadius: height / 2, backgroundColor: colors.track, overflow: 'hidden' }, style]}
    >
      <View style={{ height, width: `${Math.round(f * 100)}%`, borderRadius: height / 2, backgroundColor: fill }} />
    </View>
  );
}

/**
 * Bar + "3 of 7 · 2 required left" from `progressSummary()` / `progressSummaryFromRows()` (src/ui-logic/progressSummary.ts).
 * The text turns amber while a required item is left, green when all done.
 */
export function ProgressSummary({ view, style }: { view: ProgressSummaryView; style?: StyleProp<ViewStyle> }) {
  const color = view.tone === 'done' ? tones.done.fg : view.tone === 'needs' ? tones.needs.fg : colors.text2;
  return (
    <View
      accessible accessibilityRole="progressbar" accessibilityLabel={view.accessibilityLabel}
      accessibilityValue={{ min: 0, max: Math.max(1, view.total), now: view.done }}
      style={[{ flexDirection: 'row', alignItems: 'center', gap: space.md }, style]}
    >
      {view.empty ? null : <ProgressBar fraction={view.fraction} tone={view.tone} style={{ flex: 1, maxWidth: 120 }} />}
      <Text style={[typo.secondary, { color, fontWeight: '600', fontVariant: ['tabular-nums'], flexShrink: 1 }]} numberOfLines={1}>
        {view.text}
      </Text>
    </View>
  );
}

// ------------------------------------------------------------------ Button

export type ButtonVariant = 'primary' | 'secondary' | 'quiet';

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  /** primary: 52 dp, white on blue · secondary: 48 dp, blue outline · quiet: blue text, 48 dp hit area */
  variant?: ButtonVariant;
  /** leading icon */
  icon?: IconName;
  /** red instead of blue (destructive) */
  tone?: 'danger';
  disabled?: boolean;
  /** spinner, presses ignored */
  busy?: boolean;
  haptic?: HapticKind | false;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** flex: 1, for buttons sharing a row (BottomBar does this for you) */
  flex?: boolean;
  /** width of its content instead of the full width of its area */
  compact?: boolean;
  /** 40 dp tall (hit area still 48 dp via hitSlop), for a button inside a dense row; implies `compact` */
  small?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** Extra touch area around a 40 dp `small` button, so the target stays 48 dp. */
const SMALL_SLOP = { top: 4, bottom: 4, left: 4, right: 4 };

export function Button({
  label, onPress, variant = 'primary', icon, tone, disabled, busy, haptic, accessibilityLabel, accessibilityHint,
  flex, compact, small, style,
}: ButtonProps) {
  const danger = tone === 'danger';
  const accent = danger ? tones.late.fg : colors.action;
  const primary = variant === 'primary';
  const quiet = variant === 'quiet';
  const fg = primary ? colors.onAction : accent;
  const box: ViewStyle = {
    minHeight: small ? 40 : primary ? size.primary : size.secondary,
    borderRadius: radius.button,
    paddingHorizontal: quiet || small ? space.md : space.xl,
    alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: space.sm,
    backgroundColor: primary ? accent : quiet ? 'transparent' : colors.card,
    ...(variant === 'secondary' ? { borderWidth: 1.5, borderColor: accent } : null),
    ...(flex ? { flex: 1 } : compact || quiet || small ? { alignSelf: 'flex-start' } : { alignSelf: 'stretch' }),
  };
  const labelStyle: TextStyle = { ...typo.button, color: fg, flexShrink: 1, textAlign: 'center' };
  return (
    <PressableScale
      onPress={busy ? undefined : onPress} disabled={disabled} haptic={haptic}
      accessibilityLabel={accessibilityLabel ?? label} accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      ripple={primary ? colors.rippleOnPrimary : true}
      hitSlop={small ? SMALL_SLOP : undefined}
      style={[box, style]}
    >
      {busy ? <ActivityIndicator color={fg} /> : icon ? <Icon name={icon} size={size.iconSmall} color={fg} /> : null}
      <Text style={labelStyle} numberOfLines={2}>{label}</Text>
    </PressableScale>
  );
}

/** 48 dp round-ish icon-only button (header ⋮, close, back). `accessibilityLabel` is required. */
export function IconButton({ name, onPress, accessibilityLabel, accessibilityHint, color = colors.text, haptic = 'light', style }: {
  name: IconName; onPress?: () => void; accessibilityLabel: string; accessibilityHint?: string; color?: string;
  haptic?: HapticKind | false; style?: StyleProp<ViewStyle>;
}) {
  return (
    <PressableScale
      onPress={onPress} haptic={haptic} accessibilityLabel={accessibilityLabel} accessibilityHint={accessibilityHint}
      style={[{ width: size.iconButton, height: size.iconButton, borderRadius: size.iconButton / 2, alignItems: 'center', justifyContent: 'center' }, style]}
    >
      <Icon name={name} color={color} />
    </PressableScale>
  );
}

// ------------------------------------------------------------------ Segmented

export interface SegmentOption<K extends string = string> {
  key: K;
  label: string;
  /** shown after the label: 2, "4 left" */
  count?: number | string | null;
  /** small blue dot (unread) */
  dot?: boolean;
  accessibilityLabel?: string;
}

/**
 * Two (or three) equal segments, 48 dp, never clips: each label is one line and shrinks to fit when the phone's
 * font scale is large. `[ Open 2 | Completed 2 ]`, `[ Checklist 4 left | Messages • ]`.
 */
export function Segmented<K extends string>({ options, value, onChange, style }: {
  options: readonly SegmentOption<K>[]; value: K; onChange: (key: K) => void; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      accessibilityRole="tablist"
      style={[{ flexDirection: 'row', minHeight: size.segmented, padding: 3, borderRadius: radius.button, backgroundColor: colors.track, gap: 3 }, style]}
    >
      {options.map((o) => {
        const on = o.key === value;
        const count = o.count === null || o.count === undefined || o.count === '' ? null : String(o.count);
        return (
          <PressableScale
            key={o.key} onPress={() => { if (!on) onChange(o.key); }} scaleTo={1} haptic={on ? false : 'selection'}
            accessibilityRole="tab" accessibilityState={{ selected: on }}
            accessibilityLabel={o.accessibilityLabel ?? [o.label, count, o.dot ? 'new' : null].filter(Boolean).join(', ')}
            style={{
              flex: 1, flexBasis: 0, minHeight: size.segmented - 6, borderRadius: radius.button - 3,
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.sm, gap: 6,
              backgroundColor: on ? colors.card : 'transparent', borderWidth: 1, borderColor: on ? colors.border : 'transparent',
            }}
          >
            <Text
              numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}
              style={{ flexShrink: 1, fontSize: 16, lineHeight: 22, fontWeight: on ? '700' : '600', color: on ? colors.text : colors.text2 }}
            >
              {o.label}
              {count ? <Text style={{ fontVariant: ['tabular-nums'], color: on ? colors.text2 : colors.text3, fontWeight: '600' }}>{`  ${count}`}</Text> : null}
            </Text>
            {o.dot ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.action }} /> : null}
          </PressableScale>
        );
      })}
    </View>
  );
}

// ------------------------------------------------------------------ StatusLine

/**
 * The one sync line: "Everything sent" / "3 waiting for signal" / "Sending 2 of 5" / "1 not sent", from
 * `statusLine(snapshot)` (src/ui-logic/statusLine.ts). `onPress` → Outbox (adds a chevron).
 * Connected version: `SyncStatusLine` in src/ui/StatusStack.tsx.
 */
export function StatusLine({ status, onPress, style }: { status: StatusLineView; onPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const t = tones[status.tone];
  const sent = status.kind === 'sent';
  const body = (
    <>
      <Icon name={status.icon} size={size.iconSmall} color={t.fg} />
      <Text style={[typo.secondary, { flex: 1, color: sent ? tones.done.fg : t.fg, fontWeight: '600', fontVariant: ['tabular-nums'] }]} numberOfLines={1}>
        {status.text}
      </Text>
      {onPress ? <Icon name="chevron-right" size={size.iconSmall} color={t.fg} /> : null}
    </>
  );
  const box: ViewStyle = {
    flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: size.touch, paddingHorizontal: space.md,
    borderRadius: radius.button, borderWidth: 1,
    backgroundColor: sent ? colors.card : t.bg, borderColor: sent ? colors.border : t.border,
  };
  if (!onPress) {
    return <View accessible accessibilityRole="text" accessibilityLiveRegion="polite" accessibilityLabel={status.text} style={[box, style]}>{body}</View>;
  }
  return (
    <PressableScale
      onPress={onPress} scaleTo={1} accessibilityLabel={status.text} accessibilityHint="Opens the Outbox"
      accessibilityLiveRegion="polite" style={[box, style]}
    >
      {body}
    </PressableScale>
  );
}

// ------------------------------------------------------------------ FactRow / Facts

/** Label over value ("INSURER" / "IndusInd"). Empty values are not rendered (say it once, never "—"). */
export function FactRow({ label, value, style }: { label: string; value?: ReactNode; style?: StyleProp<ViewStyle> }) {
  if (value === null || value === undefined || value === '') return null;
  return (
    <View accessible style={[{ gap: 2 }, style]}>
      <Text style={typo.label}>{label}</Text>
      {typeof value === 'string' || typeof value === 'number' ? <Text style={typo.body} selectable>{value}</Text> : value}
    </View>
  );
}

export function Facts({ items, style }: { items: readonly { label: string; value?: string | number | null }[]; style?: StyleProp<ViewStyle> }) {
  const shown = items.filter((i) => i.value !== null && i.value !== undefined && i.value !== '');
  if (shown.length === 0) return null;
  return (
    <View style={[{ gap: space.md }, style]}>
      {shown.map((i) => <FactRow key={i.label} label={i.label} value={i.value ?? undefined} />)}
    </View>
  );
}

// ------------------------------------------------------------------ Avatar

/**
 * Initials in a blue-tint circle. With `onPress` it is a 48 dp button (e.g. the case-list menu).
 * `name` → initials via `initials()`; or pass ready `text`. `label` is an alias of `accessibilityLabel`.
 */
export function Avatar({ name, text, size: d = size.avatar, onPress, accessibilityLabel, label, style }: {
  name?: string | null; text?: string; size?: number; onPress?: () => void; accessibilityLabel?: string; label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const a11y = accessibilityLabel ?? label;
  const circle = (
    <View
      importantForAccessibility={onPress ? 'no-hide-descendants' : 'auto'}
      style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: colors.actionTint, borderWidth: 1, borderColor: '#C7D4F7', alignItems: 'center', justifyContent: 'center' }}
    >
      <Text style={{ fontSize: Math.round(d * 0.4), fontWeight: '700', color: colors.action }} allowFontScaling={false}>{text || initials(name)}</Text>
    </View>
  );
  if (!onPress) return <View style={style} accessible accessibilityLabel={a11y ?? name ?? text}>{circle}</View>;
  return (
    <PressableScale
      onPress={onPress} haptic="light" accessibilityLabel={a11y ?? 'Menu'}
      style={[{ minWidth: size.touch, minHeight: size.touch, alignItems: 'center', justifyContent: 'center', borderRadius: size.touch / 2 }, style]}
    >
      {circle}
    </PressableScale>
  );
}

// ------------------------------------------------------------------ ListRow

/**
 * Row inside a Card (`<Card padded={false}>`): 56 dp, 16 padding, hairline divider above every row but the first.
 * One title line (body), optional quiet subtitle, slots left (icon / thumbnail / tick) and right (chip / button).
 */
export function ListRow({ title, subtitle, left, right, chevron, onPress, first, accessibilityLabel, accessibilityHint, titleStyle, style }: {
  title: string; subtitle?: string | null; left?: ReactNode; right?: ReactNode; chevron?: boolean; onPress?: () => void;
  /** no divider above (the first row in its card) */
  first?: boolean;
  accessibilityLabel?: string; accessibilityHint?: string; titleStyle?: StyleProp<TextStyle>; style?: StyleProp<ViewStyle>;
}) {
  const box: ViewStyle = {
    flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.row,
    paddingHorizontal: space.lg, paddingVertical: space.sm + 2,
    borderTopWidth: first ? 0 : hairline, borderTopColor: colors.border,
  };
  const content = (
    <>
      {left}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[typo.body, titleStyle]} numberOfLines={2}>{title}</Text>
        {subtitle ? <Text style={typo.secondary} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      {right}
      {chevron ? <Icon name="chevron-right" size={size.iconSmall} color={colors.text3} /> : null}
    </>
  );
  if (!onPress) return <View style={[box, style]}>{content}</View>;
  return (
    <PressableScale
      onPress={onPress} scaleTo={1} accessibilityLabel={accessibilityLabel ?? [title, subtitle].filter(Boolean).join(', ')}
      accessibilityHint={accessibilityHint} style={[box, style]}
    >
      {content}
    </PressableScale>
  );
}

// ------------------------------------------------------------------ BottomBar

/**
 * Thumb-zone action bar: white, hairline top border, 12/16 padding plus the bottom safe area.
 * Children share the width equally (`[ Take photos ] [ Mark task done ]`); one child = full width.
 * Put it outside the scrolling content (e.g. KeyboardAwareScreen `footer`).
 */
export function BottomBar({ children, style, safeArea = true }: { children?: ReactNode; style?: StyleProp<ViewStyle>; safeArea?: boolean }) {
  const insets = useSafeAreaInsets();
  const kids = Children.toArray(children).filter(Boolean);
  return (
    <View
      style={[{
        flexDirection: 'row', gap: space.md, paddingHorizontal: space.gutter, paddingTop: space.md,
        paddingBottom: space.md + (safeArea ? insets.bottom : 0),
        backgroundColor: colors.card, borderTopWidth: hairline, borderTopColor: colors.border, alignItems: 'center',
      }, style]}
    >
      {kids.map((k, i) => <View key={i} style={{ flex: 1, justifyContent: 'center' }}>{k}</View>)}
    </View>
  );
}
