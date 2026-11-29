// Motion, feedback and sheet pieces used by the thread area (case thread, viewer, file sheet, checklist, camera).
// TODO(field-foundation): minimal local stand-ins until the shared field UX foundation (src/ui/README-ux.md) is on
// this branch; then this file re-exports / adapts the shared APIs so the thread code does not change.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo, Alert, Animated, Easing, KeyboardAvoidingView, Modal, Pressable, Text, View,
  type HostInstance, type PressableProps, type StyleProp, type ViewStyle,
} from 'react-native';
import { colors } from '../../theme';

// ------------------------------------------------------------------ reduced motion

let reduced = false;
let started = false;
const motionListeners = new Set<(v: boolean) => void>();
function startMotion() {
  if (started) return;
  started = true;
  void AccessibilityInfo.isReduceMotionEnabled().then((v) => { reduced = v; motionListeners.forEach((l) => l(v)); }).catch(() => {});
  AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => { reduced = v; motionListeners.forEach((l) => l(v)); });
}

export function useReducedMotion(): boolean {
  startMotion();
  const [v, setV] = useState(reduced);
  useEffect(() => {
    motionListeners.add(setV);
    return () => { motionListeners.delete(setV); };
  }, []);
  return v;
}

export const DURATION = { fast: 120, base: 200, slow: 280 } as const;

// ------------------------------------------------------------------ haptics

// TODO(field-foundation): expo-haptics arrives with the foundation; until then haptics do nothing.
export const haptic = {
  light: () => {},
  selection: () => {},
  success: () => {},
  warning: () => {},
  error: () => {},
} as const;

// ------------------------------------------------------------------ press feedback

export type PressableScaleProps = Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  /** how far it shrinks while pressed (default 0.97) */
  scaleTo?: number;
};

/** Pressable that shrinks a little while pressed (no motion with reduce motion on). */
export function PressableScale({ style, children, scaleTo = 0.97, onPressIn, onPressOut, ...rest }: PressableScaleProps) {
  const still = useReducedMotion();
  const [scale] = useState(() => new Animated.Value(1));
  const to = (v: number) => Animated.timing(scale, { toValue: v, duration: DURATION.fast, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  return (
    <Pressable
      {...rest}
      onPressIn={(e) => { if (!still) to(scaleTo); onPressIn?.(e); }}
      onPressOut={(e) => { if (!still) to(1); onPressOut?.(e); }}
    >
      <Animated.View style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>
    </Pressable>
  );
}

// ------------------------------------------------------------------ enter animation

/** Fades and slides a new item in once (when `animate`); plain view with reduce motion on. */
export function EnterItem({ animate, children, style, from = 12 }: { animate: boolean; children?: ReactNode; style?: StyleProp<ViewStyle>; from?: number }) {
  const still = useReducedMotion();
  const run = animate && !still;
  const [v] = useState(() => new Animated.Value(run ? 0 : 1));
  useEffect(() => {
    if (!run) return;
    Animated.timing(v, { toValue: 1, duration: DURATION.slow, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [run, v]);
  if (!run) return <View style={style}>{children}</View>;
  const translateY = v.interpolate({ inputRange: [0, 1], outputRange: [from, 0] });
  return <Animated.View style={[style, { opacity: v, transform: [{ translateY }] }]}>{children}</Animated.View>;
}

// ------------------------------------------------------------------ skeleton

export function Skeleton({ width, height, radius = 12, style }: { width: number | `${number}%`; height: number; radius?: number; style?: StyleProp<ViewStyle> }) {
  const still = useReducedMotion();
  const [v] = useState(() => new Animated.Value(0.5));
  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 700, useNativeDriver: true }),
      Animated.timing(v, { toValue: 0.5, duration: 700, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [still, v]);
  return <Animated.View style={[{ width, height, borderRadius: radius, backgroundColor: '#dfe3e8', opacity: still ? 0.7 : v }, style]} />;
}

// ------------------------------------------------------------------ bottom sheet

/**
 * Modal sheet from the bottom: backdrop fades, panel slides; Android Back and a tap on the backdrop close it.
 * The panel is lifted above the keyboard.
 */
export function BottomSheet({ visible, onClose, title, children, maxHeight = '85%', accessibilityLabel }: {
  visible: boolean; onClose: () => void; title?: string; children?: ReactNode; maxHeight?: `${number}%` | number; accessibilityLabel?: string;
}) {
  const still = useReducedMotion();
  const [shown, setShown] = useState(visible);
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (visible) {
      setShown(true);
      Animated.timing(v, { toValue: 1, duration: still ? 0 : DURATION.slow, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    } else {
      Animated.timing(v, { toValue: 0, duration: still ? 0 : DURATION.base, easing: Easing.in(Easing.quad), useNativeDriver: true })
        .start(({ finished }) => { if (finished) setShown(false); });
    }
  }, [visible, still, v]);
  const translateY = v.interpolate({ inputRange: [0, 1], outputRange: [400, 0] });
  return (
    <Modal visible={shown} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.4)', opacity: v }}>
          <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        </Animated.View>
        <Animated.View
          accessibilityViewIsModal accessibilityLabel={accessibilityLabel ?? title}
          style={{
            backgroundColor: colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 20, paddingTop: 8,
            paddingBottom: 24, maxHeight, transform: [{ translateY }],
          }}
        >
          <View style={{ alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: 8 }} />
          {title ? <Text accessibilityRole="header" style={{ fontSize: 22, fontWeight: '700', color: colors.text, marginBottom: 8 }}>{title}</Text> : null}
          {children}
        </Animated.View>
        <SnackHost />
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ------------------------------------------------------------------ confirm

export interface ConfirmOptions {
  title: string;
  body?: string;
  confirm: string;
  cancel?: string;
  tone?: 'default' | 'warning' | 'danger';
}

/** Promise-based confirmation (true = confirmed). */
export function useConfirm(): (o: ConfirmOptions) => Promise<boolean> {
  return confirmDialog;
}

function confirmDialog(o: ConfirmOptions): Promise<boolean> {
  if (o.tone === 'warning' || o.tone === 'danger') haptic.warning();
  return new Promise((resolve) => {
    Alert.alert(o.title, o.body, [
      { text: o.cancel ?? 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: o.confirm, style: o.tone === 'danger' ? 'destructive' : 'default', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

// ------------------------------------------------------------------ snackbar

export type SnackTone = 'info' | 'success' | 'warning';
interface Snack { id: number; text: string; tone: SnackTone; action?: { label: string; onPress: () => void } }

let snackSeq = 0;
let current: Snack | null = null;
const snackListeners = new Set<(s: Snack | null) => void>();
const hosts: number[] = [];
let hostSeq = 0;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/** Shows a short message at the bottom (survives leaving a screen: e.g. the camera's "3 photos queued" on the thread). */
export function showSnack(text: string, opts: { tone?: SnackTone; action?: Snack['action']; ms?: number } = {}) {
  current = { id: ++snackSeq, text, tone: opts.tone ?? 'info', action: opts.action };
  snackListeners.forEach((l) => l(current));
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { current = null; snackListeners.forEach((l) => l(null)); }, opts.ms ?? 3500);
}

export function useSnack() {
  return showSnack;
}

/** Renders the snackbar; the most recently mounted host shows it (screen, or the open sheet / viewer). */
export function SnackHost({ bottom = 16 }: { bottom?: number }) {
  const [id] = useState(() => ++hostSeq);
  const [snack, setSnack] = useState<Snack | null>(current);
  const [top, setTop] = useState(false);
  const still = useReducedMotion();
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    hosts.push(id);
    const sync = () => setTop(hosts[hosts.length - 1] === id);
    const l = (s: Snack | null) => { sync(); setSnack(s); };
    snackListeners.add(l);
    snackListeners.forEach((x) => x(current));
    return () => {
      snackListeners.delete(l);
      hosts.splice(hosts.indexOf(id), 1);
      snackListeners.forEach((x) => x(current));
    };
  }, [id]);
  useEffect(() => {
    Animated.timing(v, { toValue: snack ? 1 : 0, duration: still ? 0 : DURATION.base, useNativeDriver: true }).start();
  }, [snack, still, v]);
  if (!snack || !top) return null;
  const bg = snack.tone === 'warning' ? '#4a3500' : snack.tone === 'success' ? '#1b5e20' : '#1b2430';
  return (
    <Animated.View
      pointerEvents="box-none" accessibilityLiveRegion="polite"
      style={{ position: 'absolute', left: 12, right: 12, bottom, opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, borderRadius: 10, paddingLeft: 16, paddingRight: 4, backgroundColor: bg, elevation: 6 }}>
        <Text style={{ flex: 1, color: '#fff', fontSize: 16, paddingVertical: 10 }}>{snack.text}</Text>
        {snack.action ? (
          <Pressable onPress={snack.action.onPress} accessibilityRole="button" accessibilityLabel={snack.action.label}
            style={{ minHeight: 48, minWidth: 64, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: '#8ab4f8', fontSize: 16, fontWeight: '700' }}>{snack.action.label}</Text>
          </Pressable>
        ) : null}
      </View>
    </Animated.View>
  );
}

// ------------------------------------------------------------------ keyboard

/**
 * Lifts its content (the composer) above the keyboard. KeyboardAvoidingView compares the keyboard's window position
 * with its own frame relative to its parent, so the offset is (window top of the view) − (its y in the parent):
 * the header, status bar and anything above it on the screen. Measured once laid out.
 */
export function KeyboardAware({ children, style }: { children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const ref = useRef<HostInstance>(null);
  const parentY = useRef(0);
  const [offset, setOffset] = useState(0);
  const measure = () => ref.current?.measureInWindow((_x, y) => {
    if (!Number.isFinite(y)) return;
    const next = Math.max(0, Math.round(y - parentY.current));
    setOffset((cur) => (Math.abs(cur - next) > 1 ? next : cur));
  });
  return (
    <KeyboardAvoidingView
      behavior="padding" keyboardVerticalOffset={offset} style={[{ flex: 1 }, style]}
      onLayout={(e) => { parentY.current = e.nativeEvent.layout.y; }}
    >
      <View
        ref={ref} style={{ flex: 1 }}
        onLayout={measure}
      >
        {children}
      </View>
    </KeyboardAvoidingView>
  );
}
