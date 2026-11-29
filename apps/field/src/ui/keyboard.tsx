// Keyboard helpers: Enter moves to the next field, the last field submits, and the keyboard never covers
// inputs or a bottom composer. Pure next-target logic in src/ui-logic/fieldChain.ts.
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Keyboard, KeyboardAvoidingView, ScrollView, View,
  type HostInstance, type KeyboardEvent, type ScrollViewProps, type StyleProp, type TextInputInstance, type TextInputProps, type ViewStyle,
} from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { s } from '../theme';
import { chainStep, type LastReturnKey } from '../ui-logic/fieldChain';

export type { LastReturnKey } from '../ui-logic/fieldChain';

/** Props a chained TextInput needs. Spread them: `<TextInput {...chain.props(0)} … />`. */
export type ChainedInputProps = Required<Pick<TextInputProps, 'returnKeyType' | 'onSubmitEditing' | 'submitBehavior'>> & {
  ref: (el: TextInputInstance | null) => void;
};

export interface ChainOptions {
  /** number of fields in order (index 0 = first) */
  count: number;
  /** called from the last enabled field's return key */
  onSubmit?: () => void;
  /** return key on the last field: "done" (default), "send" or "go" */
  lastKey?: LastReturnKey;
  /** per-index: false skips that field (disabled / hidden); default all enabled */
  enabled?: readonly boolean[];
}

/**
 * Non-hook form of the chain, for when refs live elsewhere.
 * `refs.current[i]` must hold the i-th TextInput (the returned `ref` callback fills it).
 */
export function chainedInputProps(index: number, refs: RefObject<(TextInputInstance | null)[]>, o: ChainOptions): ChainedInputProps {
  const enabled = o.enabled ?? Array.from({ length: o.count }, () => true);
  const step = chainStep(index, enabled, o.lastKey ?? 'done');
  return {
    ref: (el) => { refs.current[index] = el; },
    returnKeyType: step.returnKeyType,
    // keep the keyboard up while moving on; close it when the form submits
    submitBehavior: step.submits ? 'blurAndSubmit' : 'submit',
    onSubmitEditing: () => {
      if (step.next !== null) refs.current[step.next]?.focus();
      else o.onSubmit?.();
    },
  };
}

/**
 * Chain TextInputs so Enter goes to the next one and the last one submits.
 *   const chain = useFieldChain({ count: 2, onSubmit: signIn, lastKey: 'go' });
 *   <TextInput {...chain.props(0)} />  <TextInput {...chain.props(1)} secureTextEntry />
 * Not for multiline inputs in the middle of a chain (their Enter is a new line).
 */
export function useFieldChain(o: ChainOptions) {
  const refs = useRef<(TextInputInstance | null)[]>([]);
  const props = (index: number): ChainedInputProps => chainedInputProps(index, refs, o);
  const focus = useCallback((index: number) => refs.current[index]?.focus(), []);
  return { props, focus, refs };
}

// ---- keyboard state ----

export interface KeyboardState { visible: boolean; height: number; screenY: number }

/** Keyboard visibility and top edge (screen coordinates). Android fires only the "Did" events. */
export function useKeyboard(): KeyboardState {
  const [k, setK] = useState<KeyboardState>({ visible: false, height: 0, screenY: 0 });
  useEffect(() => {
    const show = (e: KeyboardEvent) => setK({ visible: true, height: e.endCoordinates.height, screenY: e.endCoordinates.screenY });
    const hide = () => setK({ visible: false, height: 0, screenY: 0 });
    const subs = [
      Keyboard.addListener('keyboardDidShow', show),
      Keyboard.addListener('keyboardDidHide', hide),
    ];
    return () => subs.forEach((x) => x.remove());
  }, []);
  return k;
}

// ---- KeyboardAwareScreen ----

/**
 * Screen wrapper that keeps inputs and a bottom bar above the keyboard.
 * - `scroll` (default true): content in a ScrollView with keyboardShouldPersistTaps="handled" (taps on buttons
 *   work while the keyboard is up). Pass `scroll={false}` when the screen has its own FlatList.
 * - `footer`: a bottom composer / action bar; it sits under the content and rises with the keyboard.
 * Uses behavior "padding" on Android too, offset by the wrapper's own position on screen, so it works whether or not
 * the window resizes for the keyboard (edge-to-edge): the padding is only the part the keyboard actually covers.
 */
export function KeyboardAwareScreen({
  children, footer, scroll = true, edges = ['bottom'], style, contentContainerStyle, scrollProps,
}: {
  children?: ReactNode;
  footer?: ReactNode;
  scroll?: boolean;
  edges?: Edge[];
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  scrollProps?: Omit<ScrollViewProps, 'children' | 'contentContainerStyle'>;
}) {
  const box = useRef<HostInstance>(null);
  const [offset, setOffset] = useState(0);
  const k = useKeyboard();
  const measure = useCallback(() => box.current?.measureInWindow((_x, y) => { if (Number.isFinite(y)) setOffset(y); }), []);
  return (
    <SafeAreaView edges={k.visible ? edges.filter((e) => e !== 'bottom') : edges} style={[s.screen, style]}>
      <View ref={box} style={{ flex: 1 }} onLayout={measure} collapsable={false}>
        <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={offset} style={{ flex: 1 }}>
          {scroll ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={[{ flexGrow: 1 }, contentContainerStyle]}
              {...scrollProps}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={{ flex: 1 }}>{children}</View>
          )}
          {footer}
        </KeyboardAvoidingView>
      </View>
    </SafeAreaView>
  );
}
