import { StyleSheet } from 'react-native';
import { duration, press } from './ui-logic/motion';

// Visual system of the field app (docs/16-field-app-design.md "Visual system").
// Built for sunlight and one thumb: solid surfaces, firm 1 dp borders instead of shadows, primary text 7:1+,
// nothing that must be read lighter than `text3`. Colour means something: blue = action, green = done,
// amber = needs you, red = failed / late, grey = information. Brand orange only on the sign-in screen.

const done = { fg: '#067647', bg: '#E7F6EC', border: '#75C69A' } as const;
const needs = { fg: '#93370D', bg: '#FEF0C7', border: '#F5B54A' } as const;
const late = { fg: '#B42318', bg: '#FDECEA', border: '#F1A39C' } as const;
const info = { fg: '#344054', bg: '#F2F4F7', border: '#D0D5DD' } as const;
const blue = { fg: '#1D4ED8', bg: '#E8EEFC', border: '#B7C8F5' } as const;

/**
 * Status colour pairs (fg on bg) plus a firm border for banners / outlined chips.
 * Meaning names (done / needs / late / info) first; colour-name aliases (blue / green / amber / red / grey) point at
 * the same values, for view-models that speak colours (src/ui-logic/caseList.ts `Tone`).
 */
export const tones = {
  /** done, sent, ticked */
  done,
  /** needs the operator (required item left, waiting for signal) */
  needs,
  /** failed, refused, overdue */
  late,
  /** plain information */
  info,
  /** action tint (blue = something you can do: "New message", share prompt) */
  blue,
  green: done,
  amber: needs,
  red: late,
  grey: info,
} as const;

export type StatusTone = 'done' | 'needs' | 'late' | 'info';
/** colour-name tones (same values as the status tones; `blue` = action tint) */
export type ColorTone = 'blue' | 'green' | 'amber' | 'red' | 'grey';

/**
 * Colours. New code uses the first block (screen … track); the legacy keys below map onto the same values so
 * screens that were not migrated keep working.
 */
export const colors = {
  // ---- surfaces
  /** screen background (grey, so white cards stand out without shadows) */
  screen: '#EEF1F4',
  card: '#FFFFFF',
  /** 1 dp card / row border */
  border: '#D3D9E0',
  /** input fill */
  field: '#F2F4F7',
  /** progress-bar track, segmented-control track */
  track: '#E4E7EC',

  // ---- text tiers
  text: '#101828',
  text2: '#475467',
  text3: '#667085',

  // ---- action blue
  action: '#1D4ED8',
  actionPressed: '#1E40AF',
  actionTint: '#E8EEFC',
  onAction: '#FFFFFF',

  /** Toyam orange: sign-in screen only */
  brand: '#E36C0A',

  /** sheet / dialog backdrop */
  overlay: 'rgba(16,24,40,0.5)',
  /** snackbar surface and text */
  inverse: '#101828',
  onInverse: '#FFFFFF',
  inverseAction: '#9DB7FF',
  skeleton: '#DDE2E8',
  ripple: 'rgba(29,78,216,0.16)',
  rippleOnPrimary: 'rgba(255,255,255,0.28)',

  // ---- legacy keys (deprecated: use the names above / `tones`)
  /** @deprecated use `colors.screen` */
  bg: '#EEF1F4',
  /** @deprecated use `colors.text2` (or `text3` for meta lines) */
  muted: '#475467',
  /** @deprecated use `colors.action` */
  primary: '#1D4ED8',
  /** @deprecated use `colors.actionPressed` */
  primaryDark: '#1E40AF',
  /** @deprecated use `colors.onAction` */
  onPrimary: '#FFFFFF',
  /** @deprecated use `tones.late.fg` (or the blue unread dot: `colors.action`) */
  badge: tones.late.fg,
  /** @deprecated use `tones.late.fg` */
  error: tones.late.fg,
  /** @deprecated use `tones.late.bg` */
  errorBg: tones.late.bg,
  /** @deprecated use `tones.late.border` */
  errorBorder: tones.late.border,
  /** @deprecated use `tones.late.fg` */
  errorText: tones.late.fg,
  /** @deprecated use `tones.done.fg` */
  success: tones.done.fg,
  /** @deprecated use `tones.done.bg` */
  successBg: tones.done.bg,
  /** @deprecated use `tones.done.border` */
  successBorder: tones.done.border,
  /** @deprecated use `tones.done.fg` */
  successText: tones.done.fg,
  /** @deprecated use `tones.needs.fg` */
  warning: tones.needs.fg,
  /** @deprecated use `tones.needs.bg` */
  warningBg: tones.needs.bg,
  /** @deprecated use `tones.needs.border` */
  warningBorder: tones.needs.border,
  /** @deprecated use `tones.needs.fg` */
  warningText: tones.needs.fg,
  /** @deprecated use `tones.info.bg` */
  infoBg: tones.info.bg,
  /** @deprecated use `tones.info.border` */
  infoBorder: tones.info.border,
  /** @deprecated use `tones.info.fg` */
  infoText: tones.info.fg,
};

/** Text-tier aliases under the names the first screens used (`ink.primary` = `colors.text` …). */
export const ink = {
  primary: colors.text, secondary: colors.text2, tertiary: colors.text3, screen: colors.screen, border: colors.border,
  action: colors.action,
} as const;

/** Spacing (dp, 4 dp grid). Screen gutter 16, card padding 16, 12 between cards, 24 between sections. */
export const space = {
  xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32,
  gutter: 16, cardPad: 16, betweenCards: 12, section: 24,
} as const;

/**
 * Sizes (dp). `touch` is the minimum tap target everywhere. Buttons: primary 52, secondary / quiet 48.
 * `control` stays the input height (56).
 */
export const size = {
  touch: 48, control: 56, iconButton: 48, gutter: 16, sheetHandle: 40,
  primary: 52, secondary: 48, segmented: 48, chip: 28, row: 56, header: 56, icon: 24, iconSmall: 20, avatar: 40,
} as const;

/** Radii: card 14, button 12, chip 8. */
export const radius = { sm: 8, md: 10, lg: 12, card: 14, button: 12, chip: 8, sheet: 20, pill: 999 } as const;

/** Hairline used for the app header and in-card row dividers. */
export const hairline = StyleSheet.hairlineWidth;

/**
 * Type scale (Roboto, the Android system font). Exactly one emphasised element per area:
 * pick the style by role, not by "make it bigger".
 */
export const typo = StyleSheet.create({
  /** screen title 22/28 bold */
  screenTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.text },
  /** card title 18/24 semibold */
  cardTitle: { fontSize: 18, lineHeight: 24, fontWeight: '600', color: colors.text },
  /** body 16/22 */
  body: { fontSize: 16, lineHeight: 22, color: colors.text },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: colors.text },
  /** secondary 15/20 */
  secondary: { fontSize: 15, lineHeight: 20, color: colors.text2 },
  /** meta line (times, counts in a list), still ≥ 4.5:1 */
  meta: { fontSize: 15, lineHeight: 20, color: colors.text3 },
  /** section / field label: 13/16 semibold, uppercase, letter-spaced, tertiary */
  label: {
    fontSize: 13, lineHeight: 16, fontWeight: '600', letterSpacing: 0.4, textTransform: 'uppercase', color: colors.text3,
  },
  /** numbers that matter (counts, due): semibold, tabular */
  num: { fontSize: 16, lineHeight: 22, fontWeight: '600', fontVariant: ['tabular-nums'], color: colors.text },
  /** button text */
  button: { fontSize: 16, lineHeight: 22, fontWeight: '700' },
  /** chip text */
  chip: { fontSize: 13, lineHeight: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
});

/**
 * @deprecated legacy type styles, now on the new scale (body 16, not 18). Use `typo`.
 * caption → meta 13, small → secondary 15, body → body 16, label → form label 15/600, title → card title 18,
 * h1 → screen title 22.
 */
export const font = StyleSheet.create({
  caption: { fontSize: 13, lineHeight: 18, color: colors.text3 },
  small: { fontSize: 15, lineHeight: 20, color: colors.text2 },
  body: { fontSize: 16, lineHeight: 22, color: colors.text },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: colors.text },
  label: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: colors.text },
  button: { fontSize: 16, lineHeight: 22, fontWeight: '700' },
  title: { fontSize: 18, lineHeight: 24, fontWeight: '600', color: colors.text },
  h1: { fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.text },
});

/** Motion tokens (ms); see src/ui-logic/motion.ts and src/ui/motion.tsx (useReducedMotion, easing). */
export const motion = { duration, press } as const;

/** @deprecated shared legacy styles, restyled to the new system. Prefer `Card`, `Button`, `typo`. */
export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.screen },
  pad: { padding: space.gutter },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.text },
  text: { fontSize: 16, lineHeight: 22, color: colors.text },
  muted: { fontSize: 15, lineHeight: 20, color: colors.text2 },
  error: { fontSize: 15, lineHeight: 20, color: tones.late.fg, marginTop: 12 },
  input: {
    minHeight: 56, borderWidth: 1, borderColor: colors.border, borderRadius: radius.button,
    paddingHorizontal: 14, fontSize: 16, backgroundColor: colors.field, color: colors.text,
  },
  label: { fontSize: 15, fontWeight: '600', color: colors.text, marginTop: 16, marginBottom: 6 },
  button: {
    minHeight: size.primary, borderRadius: radius.button, backgroundColor: colors.action,
    alignItems: 'center', justifyContent: 'center', marginTop: 24,
  },
  buttonText: { fontSize: 16, fontWeight: '700', color: colors.onAction },
  card: {
    backgroundColor: colors.card, borderRadius: radius.card, padding: space.cardPad, marginHorizontal: space.gutter,
    marginTop: space.betweenCards, borderWidth: 1, borderColor: colors.border, minHeight: 56,
  },
});
