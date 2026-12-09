// Geometric icons drawn with Views (no icon library, no SVG): 2 dp strokes in a square box (24 or 20 dp).
// One component, so a real icon set can replace it later in this file only.
//   <Icon name="camera" />   <Icon name="check" size={20} color={tones.done.fg} />
// Decorative: hidden from screen readers; label the button that holds it.
import type { ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, size as sizes } from '../theme';

export const ICON_NAMES = [
  'back', 'chevron-right', 'chevron-down', 'chevron-up', 'plus', 'camera', 'check', 'cross', 'more', 'upload',
  'clock', 'alert', 'wifi-off', 'document', 'chat', 'send', 'trash',
] as const;
export type IconName = (typeof ICON_NAMES)[number];

export interface IconProps {
  name: IconName;
  /** box size in dp, default 24 (use 20 inside chips / dense rows) */
  size?: number;
  color?: string;
  /** stroke width, default 2 */
  stroke?: number;
  style?: StyleProp<ViewStyle>;
}

type Pen = { s: number; w: number; c: string };

/** A stroke centred at (x, y) (fractions of the box), `len` long (fraction), rotated `deg`. Round caps. */
function line(p: Pen, key: string, x: number, y: number, len: number, deg: number): ReactNode {
  const L = len * p.s + p.w; // extend by the stroke so joints meet
  return (
    <View
      key={key}
      style={{
        position: 'absolute', left: x * p.s - L / 2, top: y * p.s - p.w / 2, width: L, height: p.w,
        borderRadius: p.w / 2, backgroundColor: p.c, transform: [{ rotate: `${deg}deg` }],
      }}
    />
  );
}

/** Outlined circle centred at (x, y), diameter d (fractions). `only` = which border sides are drawn (arcs). */
function ring(p: Pen, key: string, x: number, y: number, d: number, only?: 'top'): ReactNode {
  const D = d * p.s;
  return (
    <View
      key={key}
      style={{
        position: 'absolute', left: x * p.s - D / 2, top: y * p.s - D / 2, width: D, height: D, borderRadius: D / 2,
        borderWidth: p.w, borderColor: only ? 'transparent' : p.c, ...(only === 'top' ? { borderTopColor: p.c } : null),
      }}
    />
  );
}

/** Filled dot centred at (x, y) with diameter `dp` (absolute dp). */
function dot(p: Pen, key: string, x: number, y: number, dp: number): ReactNode {
  return (
    <View key={key} style={{ position: 'absolute', left: x * p.s - dp / 2, top: y * p.s - dp / 2, width: dp, height: dp, borderRadius: dp / 2, backgroundColor: p.c }} />
  );
}

/** Outlined rectangle from (x0, y0) to (x1, y1) (fractions), corner radius r (fraction). */
function box(p: Pen, key: string, x0: number, y0: number, x1: number, y1: number, r: number, fill = false): ReactNode {
  return (
    <View
      key={key}
      style={{
        position: 'absolute', left: x0 * p.s, top: y0 * p.s, width: (x1 - x0) * p.s, height: (y1 - y0) * p.s,
        borderRadius: r * p.s, ...(fill ? { backgroundColor: p.c } : { borderWidth: p.w, borderColor: p.c }),
      }}
    />
  );
}

const ARM = Math.SQRT2 * 0.25; // chevron arm length for a 0.25 × 0.25 leg

const draw: Record<IconName, (p: Pen) => ReactNode[]> = {
  back: (p) => [line(p, 'a', 0.475, 0.375, ARM, -45), line(p, 'b', 0.475, 0.625, ARM, 45)],
  'chevron-right': (p) => [line(p, 'a', 0.525, 0.375, ARM, 45), line(p, 'b', 0.525, 0.625, ARM, -45)],
  'chevron-down': (p) => [line(p, 'a', 0.375, 0.525, ARM, 45), line(p, 'b', 0.625, 0.525, ARM, -45)],
  'chevron-up': (p) => [line(p, 'a', 0.375, 0.475, ARM, -45), line(p, 'b', 0.625, 0.475, ARM, 45)],
  plus: (p) => [line(p, 'h', 0.5, 0.5, 0.6, 0), line(p, 'v', 0.5, 0.5, 0.6, 90)],
  cross: (p) => [line(p, 'a', 0.5, 0.5, 0.6, 45), line(p, 'b', 0.5, 0.5, 0.6, -45)],
  check: (p) => [line(p, 'a', 0.32, 0.62, 0.283, 45), line(p, 'b', 0.61, 0.52, 0.552, -46.5)],
  more: (p) => {
    const d = Math.max(3, p.s * 0.17);
    return [dot(p, 'a', 0.5, 0.22, d), dot(p, 'b', 0.5, 0.5, d), dot(p, 'c', 0.5, 0.78, d)];
  },
  upload: (p) => [
    line(p, 'shaft', 0.5, 0.42, 0.48, 90),
    line(p, 'l', 0.41, 0.27, 0.255, -45), line(p, 'r', 0.59, 0.27, 0.255, 45),
    line(p, 'tray', 0.5, 0.84, 0.6, 0), line(p, 'tl', 0.2, 0.77, 0.14, 90), line(p, 'tr', 0.8, 0.77, 0.14, 90),
  ],
  clock: (p) => [ring(p, 'o', 0.5, 0.5, 0.82), line(p, 'm', 0.5, 0.4, 0.2, 90), line(p, 'h', 0.575, 0.5, 0.15, 0)],
  alert: (p) => [ring(p, 'o', 0.5, 0.5, 0.82), line(p, 'bar', 0.5, 0.42, 0.22, 90), dot(p, 'dot', 0.5, 0.68, p.w * 1.5)],
  'wifi-off': (p) => [
    ring(p, 'outer', 0.5, 0.74, 0.9, 'top'), ring(p, 'inner', 0.5, 0.74, 0.5, 'top'), dot(p, 'dot', 0.5, 0.74, p.w * 2),
    line(p, 'slash', 0.5, 0.5, 0.92, 47),
  ],
  camera: (p) => [
    box(p, 'bump', 0.34, 0.17, 0.66, 0.33, 0.04, true),
    box(p, 'body', 0.08, 0.28, 0.92, 0.84, 0.12),
    ring(p, 'lens', 0.5, 0.56, 0.3),
  ],
  document: (p) => [
    box(p, 'page', 0.2, 0.08, 0.8, 0.92, 0.08),
    line(p, 'l1', 0.5, 0.36, 0.3, 0), line(p, 'l2', 0.5, 0.52, 0.3, 0), line(p, 'l3', 0.46, 0.68, 0.22, 0),
  ],
  chat: (p) => [
    box(p, 'bubble', 0.08, 0.14, 0.92, 0.7, 0.14),
    line(p, 'ta', 0.25, 0.77, 0.2, 119), line(p, 'tb', 0.33, 0.775, 0.3, -33),
  ],
  send: (p) => [line(p, 'shaft', 0.48, 0.5, 0.6, 0), line(p, 'a', 0.7, 0.39, 0.3, 45), line(p, 'b', 0.7, 0.61, 0.3, -45)],
  // D80 "Delete this file": lid, handle, can with two ribs
  trash: (p) => [
    line(p, 'lid', 0.5, 0.24, 0.68, 0),
    box(p, 'handle', 0.39, 0.1, 0.61, 0.24, 0.04),
    box(p, 'can', 0.24, 0.3, 0.76, 0.9, 0.08),
    line(p, 'r1', 0.42, 0.6, 0.3, 90), line(p, 'r2', 0.58, 0.6, 0.3, 90),
  ],
};

export function Icon({ name, size = sizes.icon, color = colors.text, stroke = 2, style }: IconProps) {
  const p: Pen = { s: size, w: stroke, c: color };
  return (
    <View
      importantForAccessibility="no-hide-descendants" accessibilityElementsHidden pointerEvents="none"
      style={[{ width: size, height: size, overflow: 'hidden' }, style]}
    >
      {draw[name](p)}
    </View>
  );
}
