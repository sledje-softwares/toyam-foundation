// D83 selection mode of the thread: which sent photos go into a PDF. The case screen owns the state and provides
// it; tiles read it (long-press starts, tap toggles, page number on selected tiles, others dimmed).
import { createContext, useContext } from 'react';
import { Text, View } from 'react-native';
import { colors } from '../../theme';

export interface PdfSelectionState {
  /** selection mode on */
  active: boolean;
  /** evidence ids in page order */
  selected: readonly string[];
  /** evidence ids that can be pages (own stored photos of the shown task) */
  selectable: ReadonlySet<string>;
  start: (evidenceId: string) => void;
  toggle: (evidenceId: string) => void;
}

const NONE: PdfSelectionState = { active: false, selected: [], selectable: new Set(), start: () => {}, toggle: () => {} };

export const PdfSelectionContext = createContext<PdfSelectionState>(NONE);

export function usePdfSelection(): PdfSelectionState {
  return useContext(PdfSelectionContext);
}

/** Corner mark of a tile in selection mode: empty circle, or the page number in a filled circle. */
export function SelectMark({ page }: { page: number | null }) {
  const on = page !== null;
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute', right: 6, top: 6, width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
        backgroundColor: on ? colors.primary : 'rgba(0,0,0,0.35)', borderWidth: 2, borderColor: '#fff',
      }}
    >
      {on ? <Text style={{ color: colors.onPrimary, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{page}</Text> : null}
    </View>
  );
}
