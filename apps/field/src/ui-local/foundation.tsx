// TODO(field-foundation): stand-ins for agent G's shared pieces (PressableScale, useSnackbar, useConfirm, Skeleton,
// EmptyState). Replace each with the import from src/ui once G's foundation is on main, then delete this file.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Alert, Animated, Pressable, Text, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { colors } from '../theme';

export function PressableScale({ children, style, ...rest }: PressableProps & { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const [v] = useState(() => new Animated.Value(1));
  const to = (n: number) => Animated.timing(v, { toValue: n, duration: 90, useNativeDriver: true }).start();
  return (
    <Pressable {...rest} onPressIn={() => to(0.98)} onPressOut={() => to(1)}>
      <Animated.View style={[style, { transform: [{ scale: v }] }]}>{children}</Animated.View>
    </Pressable>
  );
}

export interface SnackAction { label: string; onPress: () => void }

/** Returns [element to render at the screen bottom, show()]. */
export function useLocalSnackbar(): [ReactNode, (text: string, action?: SnackAction) => void] {
  const [snack, setSnack] = useState<{ text: string; action?: SnackAction } | null>(null);
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((text: string, action?: SnackAction) => {
    setSnack({ text, action });
    AccessibilityInfo.announceForAccessibility(text);
    if (t.current) clearTimeout(t.current);
    t.current = setTimeout(() => setSnack(null), 5000);
  }, []);
  useEffect(() => () => { if (t.current) clearTimeout(t.current); }, []);
  const el = snack ? (
    <View accessibilityLiveRegion="polite" style={{ position: 'absolute', left: 12, right: 12, bottom: 16, backgroundColor: '#1b2430', borderRadius: 10, minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingLeft: 16 }}>
      <Text style={{ flex: 1, color: '#fff', fontSize: 16 }}>{snack.text}</Text>
      {snack.action ? (
        <Pressable onPress={() => { setSnack(null); snack.action?.onPress(); }} accessibilityRole="button" style={{ minHeight: 48, minWidth: 48, paddingHorizontal: 16, justifyContent: 'center' }}>
          <Text style={{ color: '#9cc2ff', fontSize: 16, fontWeight: '700' }}>{snack.action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  ) : null;
  return [el, show];
}

export function confirmAsk(o: { title: string; body?: string; confirm: string; cancel: string; destructive?: boolean }, onYes: () => void) {
  Alert.alert(o.title, o.body, [
    { text: o.cancel, style: 'cancel' },
    { text: o.confirm, style: o.destructive ? 'destructive' : 'default', onPress: onYes },
  ], { cancelable: true });
}

export function SkeletonBlock({ height = 96 }: { height?: number }) {
  const [v] = useState(() => new Animated.Value(0.5));
  useEffect(() => {
    const a = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 700, useNativeDriver: true }),
      Animated.timing(v, { toValue: 0.5, duration: 700, useNativeDriver: true }),
    ]));
    a.start();
    return () => a.stop();
  }, [v]);
  return <Animated.View style={{ height, borderRadius: 12, backgroundColor: colors.border, marginHorizontal: 16, marginTop: 12, opacity: v }} />;
}

export function EmptyBox({ title, body, action, onAction }: { title: string; body: string; action?: string | null; onAction?: () => void }) {
  return (
    <View style={{ alignItems: 'center', paddingHorizontal: 32, paddingTop: 48, gap: 10 }}>
      <Text style={{ fontSize: 20, fontWeight: '700', color: colors.text, textAlign: 'center' }}>{title}</Text>
      <Text style={{ fontSize: 16, color: colors.muted, textAlign: 'center' }}>{body}</Text>
      {action && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 20 }}>
          <Text style={{ fontSize: 17, fontWeight: '700', color: colors.primary }}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
