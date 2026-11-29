// Global snackbar: one message at a time at the bottom, above the safe area, the keyboard and any bottom composer
// (screens with a composer call useSnackbarOffset(height)). Queue rules in src/ui-logic/snackbarQueue.ts.
import {
  createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode,
} from 'react';
import { AccessibilityInfo, Animated, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, font, radius, size, space } from '../theme';
import {
  initialSnackState, screenReaderDuration, snackAnnouncement, snackReducer, type Snack, type SnackInput, type SnackKind,
} from '../ui-logic/snackbarQueue';
import { playHaptic } from './haptics';
import { useKeyboard } from './keyboard';
import { easing, timing, useReducedMotion } from './motion';

export type { SnackInput, SnackKind } from '../ui-logic/snackbarQueue';

export interface SnackbarApi {
  /** Show a message (queued behind the current one). Haptic by default for success / warning / error. */
  show: (input: SnackInput) => void;
  /** Hide the current one (or, with an id, drop that one). */
  dismiss: () => void;
  /** Drop everything (e.g. on sign-out). */
  clear: () => void;
}

const noop: SnackbarApi = { show: () => {}, dismiss: () => {}, clear: () => {} };
const Ctx = createContext<SnackbarApi>(noop);
const OffsetCtx = createContext<(id: number, h: number | null) => void>(() => {});

export const useSnackbar = (): SnackbarApi => useContext(Ctx);

let offsetIds = 0;
/**
 * Lift snackbars by `height` dp while this component is mounted (e.g. the thread composer's measured height).
 *   const [h, setH] = useState(0); useSnackbarOffset(h);  <View onLayout={(e) => setH(e.nativeEvent.layout.height)}>
 */
export function useSnackbarOffset(height: number) {
  const set = useContext(OffsetCtx);
  const [id] = useState(() => ++offsetIds);
  useEffect(() => { set(id, height); }, [set, id, height]);
  useEffect(() => () => set(id, null), [set, id]);
}

const kindStyle: Record<SnackKind, { bar: string; label: string }> = {
  success: { bar: colors.successBorder, label: 'Done' },
  info: { bar: colors.inverseAction, label: '' },
  warning: { bar: colors.warningBorder, label: 'Warning' },
  error: { bar: '#ff8a80', label: 'Error' },
};

export function SnackbarProvider({ children }: { children?: ReactNode }) {
  const [state, dispatch] = useReducer(snackReducer, initialSnackState);
  const [offsets, setOffsets] = useState<Record<number, number>>({});

  const api = useMemo<SnackbarApi>(() => ({
    show: (input) => dispatch({ type: 'show', input }),
    dismiss: () => dispatch({ type: 'dismiss' }),
    clear: () => dispatch({ type: 'clear' }),
  }), []);

  const setOffset = useCallback((id: number, h: number | null) => {
    setOffsets((o) => {
      if (h === null) { if (!(id in o)) return o; const n = { ...o }; delete n[id]; return n; }
      return o[id] === h ? o : { ...o, [id]: h };
    });
  }, []);
  const lift = Math.max(0, ...Object.values(offsets));

  return (
    <Ctx.Provider value={api}>
      <OffsetCtx.Provider value={setOffset}>
        <View style={{ flex: 1 }}>
          {children}
          <SnackHost
            snack={state.current} lift={lift}
            onDone={(id) => dispatch({ type: 'dismiss', id })}
          />
        </View>
      </OffsetCtx.Provider>
    </Ctx.Provider>
  );
}

function SnackHost({ snack, lift, onDone }: { snack: Snack | null; lift: number; onDone: (id: number) => void }) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const kb = useKeyboard();
  const [rootH, setRootH] = useState(0);
  const [v] = useState(() => new Animated.Value(0));
  const hiding = useRef(false);

  const hide = useCallback((id: number) => {
    if (hiding.current) return;
    hiding.current = true;
    timing(v, 0, 'toast', { reduced, easing: easing.accelerate }).start(() => { hiding.current = false; onDone(id); });
  }, [v, reduced, onDone]);

  useEffect(() => {
    if (!snack) return;
    hiding.current = false;
    v.setValue(0);
    timing(v, 1, 'toast', { reduced, easing: easing.decelerate }).start();
    if (snack.haptic) playHaptic(snack.kind === 'info' ? 'light' : snack.kind);
    AccessibilityInfo.announceForAccessibility(snackAnnouncement(snack));
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    if (snack.duration > 0) {
      AccessibilityInfo.isScreenReaderEnabled().then(
        (sr) => { if (!cancelled) timer = setTimeout(() => hide(snack.id), screenReaderDuration(snack.duration, sr)); },
        () => { if (!cancelled) timer = setTimeout(() => hide(snack.id), snack.duration); },
      );
    }
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
    // only when a new snack becomes current
  }, [snack?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The part of the window the keyboard covers (0 when the window already resized for it).
  const kbCover = kb.visible && rootH > 0 ? Math.max(0, rootH - kb.screenY) : 0;
  const bottom = (kbCover > 0 ? kbCover : insets.bottom) + lift + space.md;

  return (
    <View
      pointerEvents="box-none"
      onLayout={(e) => setRootH(e.nativeEvent.layout.height)}
      style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'flex-end' }}
    >
      {snack ? (
        <Animated.View
          accessibilityLiveRegion={snack.kind === 'error' ? 'assertive' : 'polite'}
          style={{
            marginHorizontal: space.md, marginBottom: bottom, opacity: v,
            transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 0 : 24, 0] }) }],
          }}
        >
          <View style={{
            flexDirection: 'row', alignItems: 'center', minHeight: size.control, borderRadius: radius.lg,
            backgroundColor: colors.inverse, borderLeftWidth: 6, borderLeftColor: kindStyle[snack.kind].bar,
            paddingLeft: space.lg, paddingRight: space.xs, elevation: 6,
          }}>
            <Pressable
              style={{ flex: 1, paddingVertical: space.md, minHeight: size.touch, justifyContent: 'center' }}
              onPress={() => hide(snack.id)}
              accessibilityRole="button"
              accessibilityLabel={`${kindStyle[snack.kind].label ? `${kindStyle[snack.kind].label}: ` : ''}${snack.message}`}
              accessibilityHint="Double tap to dismiss"
            >
              <Text style={[font.body, { color: colors.onInverse }]}>{snack.message}</Text>
            </Pressable>
            {snack.action ? (
              <Pressable
                onPress={() => { snack.action?.onPress(); hide(snack.id); }}
                accessibilityRole="button" accessibilityLabel={snack.action.label}
                android_ripple={{ color: colors.rippleOnPrimary }}
                style={{ minHeight: size.touch, minWidth: size.touch, paddingHorizontal: space.md, justifyContent: 'center', borderRadius: radius.md }}
              >
                <Text style={[font.button, { color: colors.inverseAction }]}>{snack.action.label.toUpperCase()}</Text>
              </Pressable>
            ) : null}
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}
