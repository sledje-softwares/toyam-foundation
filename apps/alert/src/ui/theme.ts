// Visual system of Toyam Alert (design brief in README.md). Same tokens as the field app's kit (apps/field/src/theme.ts:
// firm 1 dp borders, no shadows, text 7:1+, colour always with a label) so the firm's two phone apps feel the same.
// Differences, from the moment (woken at night, adrenaline, one look): red is reserved for an open SOS, green for
// "acknowledged", and the alert screen uses larger type (name 28, buttons 56 dp).
import { StyleSheet } from 'react-native';

export const tones = {
  /** acknowledged, all good */
  done: { fg: '#067647', bg: '#E7F6EC', border: '#75C69A' },
  /** needs this person (a setting to fix) */
  needs: { fg: '#93370D', bg: '#FEF0C7', border: '#F5B54A' },
  /** open SOS, will not ring */
  late: { fg: '#B42318', bg: '#FDECEA', border: '#F1A39C' },
  info: { fg: '#344054', bg: '#F2F4F7', border: '#D0D5DD' },
} as const;

export type Tone = keyof typeof tones;

export const colors = {
  screen: '#EEF1F4',
  card: '#FFFFFF',
  border: '#D3D9E0',
  field: '#F2F4F7',
  text: '#101828',
  text2: '#475467',
  text3: '#667085',
  action: '#1D4ED8',
  actionPressed: '#1E40AF',
  onAction: '#FFFFFF',
  /** the SOS header and banners */
  sos: '#B42318',
  sosPressed: '#912018',
  onSos: '#FFFFFF',
  onSos2: '#FDE2DF',
  /** the acknowledged header */
  acked: '#067647',
  onAcked2: '#D1FADF',
  overlay: 'rgba(16,24,40,0.5)',
};

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, gutter: 16 } as const;
export const size = { touch: 48, primary: 52, big: 56, secondary: 48, control: 56 } as const;
export const radius = { chip: 8, button: 12, card: 14, sheet: 20 } as const;
export const hairline = StyleSheet.hairlineWidth;

export const typo = StyleSheet.create({
  screenTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.text },
  cardTitle: { fontSize: 18, lineHeight: 24, fontWeight: '600', color: colors.text },
  body: { fontSize: 16, lineHeight: 22, color: colors.text },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: colors.text },
  secondary: { fontSize: 15, lineHeight: 20, color: colors.text2 },
  meta: { fontSize: 15, lineHeight: 20, color: colors.text3, fontVariant: ['tabular-nums'] },
  label: {
    fontSize: 13, lineHeight: 16, fontWeight: '600', letterSpacing: 0.4, textTransform: 'uppercase', color: colors.text3,
  },
  button: { fontSize: 16, lineHeight: 22, fontWeight: '700' },
  bigButton: { fontSize: 18, lineHeight: 24, fontWeight: '700' },
  chip: { fontSize: 13, lineHeight: 16, fontWeight: '600' },
  /** alert screen: the FE's name */
  sosName: { fontSize: 28, lineHeight: 34, fontWeight: '800', color: colors.onSos },
});
