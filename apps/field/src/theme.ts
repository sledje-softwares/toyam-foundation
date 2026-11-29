import { StyleSheet } from 'react-native';
import { duration, press } from './ui-logic/motion';

/**
 * Colours. Text pairs keep at least 4.5:1 contrast (most are 7:1+) for reading outdoors in sunlight.
 * The original keys (bg … error) are unchanged; status colours come in fg / bg / border triples.
 */
export const colors = {
  bg: '#f6f7f9',
  card: '#ffffff',
  text: '#1b2430',
  muted: '#5d6b7a',
  primary: '#1f5fbf',
  /** pressed / darker primary */
  primaryDark: '#174a96',
  onPrimary: '#ffffff',
  badge: '#c62828',
  border: '#d5dae1',
  error: '#b3261e',
  errorBg: '#fde8e7',
  errorBorder: '#e8a19c',
  errorText: '#7a1712',
  success: '#1b7a3a',
  successBg: '#e5f4ea',
  successBorder: '#8fcca2',
  successText: '#0f4d24',
  warning: '#8a5a00',
  warningBg: '#fff3d6',
  warningBorder: '#e8b84a',
  warningText: '#4a3500',
  infoBg: '#e7effb',
  infoBorder: '#9db8e3',
  infoText: '#0e3470',
  /** sheet / dialog backdrop */
  overlay: 'rgba(0,0,0,0.45)',
  /** snackbar surface and text */
  inverse: '#1b2430',
  onInverse: '#ffffff',
  inverseAction: '#9cc2ff',
  skeleton: '#e3e7ec',
  ripple: 'rgba(31,95,191,0.18)',
  rippleOnPrimary: 'rgba(255,255,255,0.28)',
};

/** Spacing scale (dp). */
export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 } as const;

/** Sizes (dp). `touch` is the minimum tap target everywhere; `control` is the standard button / input height. */
export const size = { touch: 48, control: 56, iconButton: 48, gutter: 16, sheetHandle: 40 } as const;

export const radius = { sm: 8, md: 10, lg: 12, sheet: 20, pill: 999 } as const;

/** Type scale, readable outdoors: body text is 18, nothing interactive below 16. */
export const font = StyleSheet.create({
  caption: { fontSize: 14, lineHeight: 19, color: colors.muted },
  small: { fontSize: 16, lineHeight: 22, color: colors.muted },
  body: { fontSize: 18, lineHeight: 25, color: colors.text },
  bodyStrong: { fontSize: 18, lineHeight: 25, fontWeight: '600', color: colors.text },
  label: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: colors.text },
  button: { fontSize: 18, lineHeight: 24, fontWeight: '700' },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.text },
  h1: { fontSize: 26, lineHeight: 32, fontWeight: '700', color: colors.text },
});

/** Motion tokens (ms); see src/ui-logic/motion.ts and src/ui/motion.tsx (useReducedMotion, easing). */
export const motion = { duration, press } as const;

/** Large tap targets (at least 56 dp) and plain type for outdoor use. */
export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pad: { padding: 20 },
  title: { fontSize: 26, fontWeight: '700', color: colors.text },
  text: { fontSize: 18, color: colors.text },
  muted: { fontSize: 16, color: colors.muted },
  error: { fontSize: 16, color: colors.error, marginTop: 12 },
  input: {
    minHeight: 56, borderWidth: 1, borderColor: colors.border, borderRadius: 10,
    paddingHorizontal: 14, fontSize: 18, backgroundColor: colors.card, color: colors.text,
  },
  label: { fontSize: 16, fontWeight: '600', color: colors.text, marginTop: 16, marginBottom: 6 },
  button: {
    minHeight: 56, borderRadius: 10, backgroundColor: colors.primary,
    alignItems: 'center', justifyContent: 'center', marginTop: 24,
  },
  buttonText: { fontSize: 18, fontWeight: '700', color: colors.onPrimary },
  card: {
    backgroundColor: colors.card, borderRadius: 12, padding: 16, marginHorizontal: 16, marginTop: 12,
    borderWidth: 1, borderColor: colors.border, minHeight: 56,
  },
});
