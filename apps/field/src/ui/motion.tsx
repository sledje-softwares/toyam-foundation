// Motion helpers. Every animation reads useReducedMotion(): with the phone's "Remove animations" setting on,
// durations become 0 and nothing moves (src/ui-logic/motion.ts motionDuration / enterOffset).
// Built on React Native's Animated with the native driver (transform / opacity only).
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  AccessibilityInfo, Animated, Easing, Pressable, View,
  type GestureResponderEvent, type PressableProps, type StyleProp, type ViewStyle,
} from 'react-native';
import { colors, radius as radii } from '../theme';
import {
  diffNewKeys, duration as durations, enterOffset, motionDuration, press, staggerDelay, type DurationToken,
} from '../ui-logic/motion';
import { playHaptic, type HapticKind } from './haptics';

// ---- reduce motion: one shared subscription for the whole app ----

let reduced = false;
let started = false;
const listeners = new Set<() => void>();
const emit = (v: boolean) => { if (v !== reduced) { reduced = v; listeners.forEach((l) => l()); } };

function start() {
  if (started) return;
  started = true;
  AccessibilityInfo.isReduceMotionEnabled().then(emit, () => {});
  AccessibilityInfo.addEventListener('reduceMotionChanged', emit);
}

function subscribe(cb: () => void) {
  start();
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** true when the phone asks for reduced motion ("Remove animations"). Updates live. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, () => reduced, () => false);
}

/** Current value outside React (e.g. in an event handler). */
export const isReducedMotion = (): boolean => { start(); return reduced; };

/** Easing curves (Material standard / decelerate / accelerate). */
export const easing = {
  standard: Easing.bezier(0.2, 0, 0, 1),
  decelerate: Easing.bezier(0, 0, 0, 1),
  accelerate: Easing.bezier(0.3, 0, 1, 1),
};

/** `{ reduced, ms(token) }`: ms() is 0 when reduce motion is on. */
export function useMotion() {
  const r = useReducedMotion();
  return useMemo(() => ({ reduced: r, ms: (d: DurationToken | number) => motionDuration(d, r) }), [r]);
}

/** Animated.timing with the native driver that honours reduce motion. */
export function timing(
  value: Animated.Value, toValue: number, d: DurationToken | number,
  opts: { easing?: (t: number) => number; delay?: number; reduced?: boolean } = {},
): Animated.CompositeAnimation {
  const r = opts.reduced ?? isReducedMotion();
  return Animated.timing(value, {
    toValue, duration: motionDuration(d, r), delay: r ? 0 : opts.delay ?? 0,
    easing: opts.easing ?? easing.standard, useNativeDriver: true,
  });
}

// ---- PressableScale ----

export type PressableScaleProps = Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  /** haptic played on press (not on press-in); default none */
  haptic?: HapticKind | false;
  /** press-in scale, default 0.97; 1 = opacity only (use for full-width rows) */
  scaleTo?: number;
  /** Android ripple: true = theme ripple, a colour string, or false (default true) */
  ripple?: boolean | string;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * Pressable with press feedback: scales down a little and dims on press-in, Android ripple, optional haptic.
 * Default accessibilityRole "button". Give it a minHeight of size.touch (48) or more.
 */
export function PressableScale({
  style, children, haptic, scaleTo = press.scale, ripple = true, onPressIn, onPressOut, onPress, disabled, ...rest
}: PressableScaleProps) {
  const [v] = useState(() => new Animated.Value(0));
  const r = useReducedMotion();
  const to = (n: number) => timing(v, n, 'fast', { reduced: r, easing: easing.standard }).start();
  const scale = v.interpolate({ inputRange: [0, 1], outputRange: [1, r ? 1 : scaleTo] });
  const opacity = v.interpolate({ inputRange: [0, 1], outputRange: [1, press.opacity] });
  const rippleColor = typeof ripple === 'string' ? ripple : colors.ripple;
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      android_ripple={ripple ? { color: rippleColor, foreground: true } : undefined}
      onPressIn={(e: GestureResponderEvent) => { to(1); onPressIn?.(e); }}
      onPressOut={(e: GestureResponderEvent) => { to(0); onPressOut?.(e); }}
      onPress={(e: GestureResponderEvent) => { playHaptic(haptic); onPress?.(e); }}
      style={[{ overflow: 'hidden' }, style, { transform: [{ scale }], opacity: disabled ? 0.45 : opacity }]}
      {...rest}
    >
      {children}
    </AnimatedPressable>
  );
}

// ---- mount animations ----

interface EnterProps {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** ms before it starts (ignored when reduced) */
  delay?: number;
  duration?: DurationToken | number;
}

/** Fades its children in on mount. */
export function FadeIn({ children, style, delay = 0, duration = 'base' }: EnterProps) {
  const r = useReducedMotion();
  const [v] = useState(() => new Animated.Value(r ? 1 : 0));
  useEffect(() => { timing(v, 1, duration, { delay, reduced: r, easing: easing.decelerate }).start(); }, [v, duration, delay, r]);
  return <Animated.View style={[style, { opacity: v }]}>{children}</Animated.View>;
}

/** Slides up a little and fades in on mount. `distance` dp, default 16. */
export function SlideUp({ children, style, delay = 0, duration = 'base', distance }: EnterProps & { distance?: number }) {
  const r = useReducedMotion();
  const [v] = useState(() => new Animated.Value(r ? 1 : 0));
  useEffect(() => { timing(v, 1, duration, { delay, reduced: r, easing: easing.decelerate }).start(); }, [v, duration, delay, r]);
  const translateY = v.interpolate({ inputRange: [0, 1], outputRange: [enterOffset(r, distance), 0] });
  return <Animated.View style={[style, { opacity: v, transform: [{ translateY }] }]}>{children}</Animated.View>;
}

/**
 * List item wrapper: slides up and fades in on mount only when `animate` is true at mount (a NEW item);
 * otherwise it renders still. Changing `animate` later never remounts the children.
 * `index` staggers several new items (index among the new ones, 0 first).
 */
export function EnterItem({ animate, index = 0, children, style }: { animate: boolean; index?: number; children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const r = useReducedMotion();
  const [play] = useState(() => animate && !r);
  const [v] = useState(() => new Animated.Value(play ? 0 : 1));
  useEffect(() => {
    if (play) timing(v, 1, 'base', { delay: staggerDelay(index, false), easing: easing.decelerate }).start();
  }, [play, v]); // eslint-disable-line react-hooks/exhaustive-deps -- index is read once, at mount
  const translateY = v.interpolate({ inputRange: [0, 1], outputRange: [play ? 12 : 0, 0] });
  return <Animated.View style={[style, { opacity: v, transform: [{ translateY }] }]}>{children}</Animated.View>;
}

/**
 * Tracks which keys appeared after the first render, so only new list items animate.
 * Returns `isNew(key)`: keys present on the first render (or when `resetKey` changes, e.g. another case) are not new.
 *   const isNew = useNewKeys(rows.map((r) => r.key), caseId);
 *   <EnterItem animate={isNew(item.key)}>…</EnterItem>
 */
export function useNewKeys(keys: readonly string[], resetKey?: string | number | null): (key: string) => boolean {
  const [st, setSt] = useState(() => ({ reset: resetKey, seen: new Set(keys), fresh: new Set<string>() }));
  let cur = st;
  if (st.reset !== resetKey) {
    cur = { reset: resetKey, seen: new Set(keys), fresh: new Set<string>() };
    setSt(cur);
  } else {
    const added = diffNewKeys(st.seen, keys);
    if (added.length > 0) {
      const seen = new Set(st.seen);
      added.forEach((k) => seen.add(k));
      cur = { reset: resetKey, seen, fresh: new Set(added) };
      setSt(cur);
    }
  }
  const fresh = cur.fresh;
  return useCallback((key: string) => fresh.has(key), [fresh]);
}

// ---- Skeleton ----

/** Loading placeholder that pulses gently (still when reduce motion is on). Hidden from screen readers. */
export function Skeleton({ width = '100%', height = 18, radius = radii.sm, style }: {
  width?: number | `${number}%`; height?: number; radius?: number; style?: StyleProp<ViewStyle>;
}) {
  const r = useReducedMotion();
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (r) { v.setValue(0); return; }
    const half = durations.shimmer / 2;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: half, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: half, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [r, v]);
  const opacity = v.interpolate({ inputRange: [0, 1], outputRange: [1, 0.45] });
  return (
    <Animated.View
      importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
      style={[{ width, height, borderRadius: radius, backgroundColor: colors.skeleton, opacity }, style]}
    />
  );
}

/** `count` card-shaped skeleton rows (title + line), for list screens while loading. Announces "Loading". */
export function SkeletonList({ count = 4, style }: { count?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={style} accessible accessibilityLabel="Loading" accessibilityRole="progressbar">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={{ backgroundColor: colors.card, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, padding: 16, marginHorizontal: 16, marginTop: 12, gap: 10 }}>
          <Skeleton width="55%" height={20} />
          <Skeleton width="80%" height={16} />
          <Skeleton width="40%" height={6} radius={3} />
        </View>
      ))}
    </View>
  );
}
