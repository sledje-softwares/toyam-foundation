// Thread-area helpers on top of the shared UX toolkit (src/ui/ux.ts, README-ux.md).
// The toolkit's snackbar sits under an open Modal, so messages about something done inside the viewer, the file sheet
// or the checklist sheet (comment saved, item added) use this small in-sheet note instead.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Text, View } from 'react-native';
import { colors, radius, space } from '../../theme';
import { timing, useReducedMotion } from '../motion';

export interface SheetNote { id: number; text: string; tone: 'success' | 'info' | 'warning' }

/** State for one in-sheet note; `show` replaces the current one, it hides after `ms`. */
export function useSheetNote(ms = 3500) {
  const [note, setNote] = useState<SheetNote | null>(null);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((text: string, tone: SheetNote['tone'] = 'info') => {
    seq.current += 1;
    setNote({ id: seq.current, text, tone });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNote(null), ms);
  }, [ms]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return { note, show };
}

/** Inline note that fades in (live region, so screen readers hear it). `floating`: over the content (viewer). */
export function SheetNoteView({ note, floating, bottom = 16 }: { note: SheetNote | null; floating?: boolean; bottom?: number }) {
  const reduced = useReducedMotion();
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!note) { v.setValue(0); return; }
    v.setValue(0);
    timing(v, 1, 'base', { reduced }).start();
  }, [note, reduced, v]);
  if (!note) return null;
  const bg = note.tone === 'success' ? colors.successBg : note.tone === 'warning' ? colors.warningBg : colors.infoBg;
  const border = note.tone === 'success' ? colors.successBorder : note.tone === 'warning' ? colors.warningBorder : colors.infoBorder;
  const fg = note.tone === 'success' ? colors.successText : note.tone === 'warning' ? colors.warningText : colors.infoText;
  return (
    <Animated.View
      pointerEvents="none" accessibilityLiveRegion="polite"
      style={[
        { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 0 : 8, 0] }) }] },
        floating ? { position: 'absolute', left: space.md, right: space.md, bottom } : { marginTop: space.sm },
      ]}
    >
      <View style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.md, backgroundColor: bg, borderWidth: 1, borderColor: border }}>
        <Text style={{ fontSize: 16, color: fg, fontWeight: '600' }}>{note.text}</Text>
      </View>
    </Animated.View>
  );
}
