// Animated bottom sheet: slides up with a fading backdrop; Android Back, a tap on the backdrop or onClose closes it.
// Keyboard-aware: inputs inside stay above the keyboard. Instant when reduce motion is on.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated, KeyboardAvoidingView, Modal, Pressable, ScrollView, Text, View, useWindowDimensions,
  type StyleProp, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radius, size, space, typo } from '../theme';
import { easing, timing, useReducedMotion } from './motion';

export interface BottomSheetProps {
  visible: boolean;
  /** Back button, backdrop tap and the sheet's own close actions call this; the parent sets visible=false. */
  onClose: () => void;
  children?: ReactNode;
  /** optional heading at the top of the sheet */
  title?: string;
  /** false: the backdrop does not close it (Back still calls onClose; ignore it there if needed) */
  dismissOnBackdrop?: boolean;
  /** content scrolls by default; false when the child scrolls itself */
  scroll?: boolean;
  /** pinned under the scrolling content (e.g. action buttons) */
  footer?: ReactNode;
  /** max height as a share of the window, default 0.85 */
  maxHeightRatio?: number;
  contentStyle?: StyleProp<ViewStyle>;
  /** accessibility label of the backdrop, default "Close" */
  closeLabel?: string;
  /** called after the close animation finished and the sheet is gone */
  onClosed?: () => void;
}

export function BottomSheet({
  visible, onClose, children, title, dismissOnBackdrop = true, scroll = true, footer, maxHeightRatio = 0.85,
  contentStyle, closeLabel = 'Close', onClosed,
}: BottomSheetProps) {
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const [mounted, setMounted] = useState(visible);
  const [v] = useState(() => new Animated.Value(0));
  const [sheetH, setSheetH] = useState(winH * 0.5);
  const closedCb = useRef(onClosed);
  useEffect(() => { closedCb.current = onClosed; });

  if (visible && !mounted) setMounted(true);

  useEffect(() => {
    if (!mounted) return;
    if (visible) {
      timing(v, 1, 'slow', { reduced, easing: easing.decelerate }).start();
    } else {
      timing(v, 0, 'base', { reduced, easing: easing.accelerate }).start(({ finished }) => {
        if (finished) { setMounted(false); closedCb.current?.(); }
      });
    }
  }, [visible, mounted, reduced, v]);

  if (!mounted) return null;
  const translateY = v.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 0 : sheetH, 0] });
  const Body = scroll ? ScrollView : View;
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.overlay, opacity: v }}>
        <Pressable
          style={{ flex: 1 }} onPress={dismissOnBackdrop ? onClose : undefined}
          accessibilityRole="button" accessibilityLabel={closeLabel}
        />
      </Animated.View>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end' }} pointerEvents="box-none">
        <Animated.View
          onLayout={(e) => setSheetH(e.nativeEvent.layout.height)}
          accessibilityViewIsModal
          style={{
            backgroundColor: colors.card, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet,
            maxHeight: winH * maxHeightRatio, paddingBottom: Math.max(insets.bottom, space.lg),
            borderTopWidth: 1, borderLeftWidth: 1, borderRightWidth: 1, borderColor: colors.border,
            transform: [{ translateY }],
          }}
        >
          <View style={{ alignItems: 'center', paddingTop: space.sm, paddingBottom: space.xs }} importantForAccessibility="no-hide-descendants">
            <View style={{ width: size.sheetHandle, height: 4, borderRadius: 2, backgroundColor: colors.text3, opacity: 0.5 }} />
          </View>
          {title ? <Text style={[typo.cardTitle, { paddingHorizontal: space.gutter, paddingTop: space.sm }]} accessibilityRole="header">{title}</Text> : null}
          <Body
            {...(scroll ? { keyboardShouldPersistTaps: 'handled' as const, contentContainerStyle: [{ padding: space.gutter }, contentStyle] } : { style: [{ padding: space.gutter }, contentStyle] })}
          >
            {children}
          </Body>
          {footer ? <View style={{ paddingHorizontal: space.gutter, gap: space.md }}>{footer}</View> : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
