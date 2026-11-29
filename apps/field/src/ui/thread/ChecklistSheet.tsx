// Checklist sheet (D41, D57): progress "x of y done" with a bar, required items still missing highlighted, ticks pop
// when the server ticks an item, operator-added items ("Added by you", Remove) and "Add item" (online only, never
// queued). Text and decisions: src/ui-logic/offline.ts (checklistView), checklistProgress.ts, checklistEdit.ts.
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Text, TextInput, View } from 'react-native';
import { colors, s } from '../../theme';
import { ITEM_MAX } from '../../ui-logic/checklistEdit';
import { checklistProgress, isMissingRequired } from '../../ui-logic/checklistProgress';
import type { Tone, TickState } from '../../ui-logic/offline';
import { BottomSheet, haptic, motion, PressableScale, useFieldChain, useReducedMotion } from '../ux';
import { SheetNoteView, useSheetNote } from './fx';

const AMBER = { bg: '#fff3d6', border: '#e8b84a', text: '#4a3500', strong: '#8a5a00' };
const GREEN = '#1b7a3a';

export interface ChecklistViewRow { id: string; text: string; state: TickState; mark: string; caption: string | null; required: boolean }
export interface ChecklistViewModel { title: string; freshness: { text: string; tone: Tone }; rows: ChecklistViewRow[] }

export interface ChecklistEditing {
  /** false: no open task to add to */
  canAdd: boolean;
  busy: boolean;
  /** server / validation message under the input */
  message: string | null;
  /** resolves true when the item was added */
  onAdd: (text: string) => Promise<boolean>;
  /** asks first (confirm); resolves true when the item was removed */
  onRemove: (itemId: string, text: string) => Promise<boolean>;
  /** per row id: "Added by you" label and whether Remove is offered */
  rowInfo: (id: string) => { addedByYou: boolean; removable: boolean };
  clearMessage: () => void;
}

/** The tick; pops once when the item turns done while the sheet is open. */
function TickMark({ state, mark }: { state: TickState; mark: string }) {
  const still = useReducedMotion();
  const prev = useRef(state);
  const [v] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const was = prev.current;
    prev.current = state;
    if (was === state || state !== 'done' || still) return;
    v.setValue(0.4);
    Animated.spring(v, { toValue: 1, friction: 4, tension: 160, useNativeDriver: true }).start();
  }, [state, still, v]);
  return (
    <Animated.Text
      accessibilityLabel={state === 'done' ? 'Done' : state === 'pending' ? 'Being sent' : 'Not done yet'}
      style={{ width: 40, fontSize: 22, textAlign: 'center', color: state === 'done' ? GREEN : colors.muted, transform: [{ scale: v }] }}
    >
      {mark}
    </Animated.Text>
  );
}

function ProgressBar({ fraction, warn }: { fraction: number; warn: boolean }) {
  const still = useReducedMotion();
  const [w] = useState(() => new Animated.Value(fraction));
  useEffect(() => {
    Animated.timing(w, { toValue: fraction, duration: still ? 0 : motion.duration.slow, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [fraction, still, w]);
  const width = w.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: '#e3e7ec', overflow: 'hidden', marginTop: 8 }}>
      <Animated.View style={{ height: 8, borderRadius: 4, width, backgroundColor: warn ? AMBER.border : GREEN }} />
    </View>
  );
}

function Btn({ label, onPress, secondary, disabled, busy, hint }: {
  label: string; onPress: () => void; secondary?: boolean; disabled?: boolean; busy?: boolean; hint?: string;
}) {
  return (
    <PressableScale
      onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      style={{
        minHeight: 56, borderRadius: 10, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8,
        backgroundColor: secondary ? colors.card : colors.primary, borderWidth: 1, borderColor: secondary ? colors.border : colors.primary,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {busy ? <ActivityIndicator color={secondary ? colors.primary : colors.onPrimary} /> : null}
      <Text style={{ fontSize: 18, fontWeight: '700', color: secondary ? colors.text : colors.onPrimary }}>{label}</Text>
    </PressableScale>
  );
}

export function ChecklistSheet({ view, online, onClose, editing }: {
  view: ChecklistViewModel | null; online: boolean; onClose: () => void; editing: ChecklistEditing;
}) {
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [offlineNote, setOfflineNote] = useState(false);
  const rows = view?.rows ?? [];
  const p = checklistProgress(rows);
  const anyRemovable = rows.some((r) => editing.rowInfo(r.id).removable);
  const done = useSheetNote();
  // keyboard Done on the item text adds it (one field: the operator RPC takes no "required" flag, the office sets it)
  const chain = useFieldChain({ count: 1, lastKey: 'done', onSubmit: () => { void submit(); } });

  function close() {
    setAdding(false);
    setText('');
    setOfflineNote(false);
    onClose();
  }

  function startAdd() {
    if (!online) { setOfflineNote(true); haptic.warning(); return; }
    setAdding(true);
    haptic.light();
  }

  async function submit() {
    if (editing.busy) return;
    if (!online) { setOfflineNote(true); haptic.warning(); return; }
    const ok = await editing.onAdd(text);
    if (ok) {
      setText('');
      setAdding(false);
      haptic.success();
      done.show('Item added · the office sees it now', 'success');
    } else {
      haptic.error();
    }
  }

  async function remove(id: string, label: string) {
    if (!online) { setOfflineNote(true); haptic.warning(); return; }
    if (await editing.onRemove(id, label)) done.show('Item removed', 'success');
  }

  return (
    <BottomSheet
      visible={view !== null} onClose={close} title={view?.title ?? 'Checklist'}
      footer={<Btn label="Close" onPress={close} secondary />}
    >
      {view ? (
        <>
          <Text style={{ fontSize: 14, color: view.freshness.tone === 'amber' ? AMBER.strong : colors.muted }}>{view.freshness.text}</Text>
          <View accessible accessibilityLabel={`${p.text}${p.requiredText ? `. ${p.requiredText}` : ''}`} style={{ marginTop: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
              <Text style={[s.text, { fontWeight: '700' }]}>{p.text}</Text>
              {p.allDone ? <Text style={{ fontSize: 16, fontWeight: '700', color: GREEN }}>All done ✓</Text> : null}
            </View>
            {p.total > 0 ? <ProgressBar fraction={p.fraction} warn={p.requiredMissing > 0} /> : null}
            {p.requiredText ? <Text style={{ fontSize: 15, fontWeight: '600', color: AMBER.strong, marginTop: 6 }}>{p.requiredText}</Text> : null}
          </View>
          <View style={{ marginTop: 8 }}>
            {rows.map((r) => {
              const info = editing.rowInfo(r.id);
              const missing = isMissingRequired(r);
              return (
                <View
                  key={r.id}
                  style={{
                    flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, borderBottomWidth: 1, borderBottomColor: colors.border,
                    backgroundColor: missing ? AMBER.bg : 'transparent', borderLeftWidth: 4, borderLeftColor: missing ? AMBER.border : 'transparent',
                    paddingVertical: 6,
                  }}
                >
                  <TickMark state={r.state} mark={r.mark} />
                  <View style={{ flex: 1 }}>
                    <Text style={s.text}>{r.text}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10 }}>
                      {r.required ? <Text style={{ fontSize: 14, fontWeight: '700', color: missing ? AMBER.strong : colors.muted }}>Required</Text> : null}
                      {info.addedByYou ? <Text style={s.muted}>Added by you</Text> : null}
                      {r.caption ? <Text style={s.muted}>{r.caption}</Text> : null}
                    </View>
                  </View>
                  {info.removable ? (
                    <PressableScale
                      onPress={() => { void remove(r.id, r.text); }}
                      accessibilityRole="button" accessibilityLabel={`Remove ${r.text}`} disabled={editing.busy}
                      style={{ minWidth: 72, minHeight: 48, alignItems: 'center', justifyContent: 'center', opacity: online ? 1 : 0.5 }}
                    >
                      <Text style={[s.text, { color: colors.error, fontWeight: '600' }]}>Remove</Text>
                    </PressableScale>
                  ) : null}
                </View>
              );
            })}
            {rows.length === 0 ? <Text style={[s.muted, { marginVertical: 12 }]}>The office has not set a checklist for this case yet.</Text> : null}
          </View>
          <SheetNoteView note={done.note} />
          {(offlineNote || (!online && (adding || anyRemovable))) && editing.canAdd ? (
            <View accessibilityLiveRegion="polite" style={{ marginTop: 10, padding: 12, borderRadius: 10, backgroundColor: AMBER.bg, borderWidth: 1, borderColor: AMBER.border }}>
              <Text style={{ fontSize: 16, color: AMBER.text }}>You are offline. Adding or removing items needs a connection; nothing is saved for later.</Text>
            </View>
          ) : null}
          {editing.canAdd ? (
            adding ? (
              <View style={{ marginTop: 12, gap: 8 }}>
                <TextInput
                  {...chain.props(0)}
                  value={text} autoFocus
                  onChangeText={(t) => { setText(t); if (editing.message) editing.clearMessage(); }}
                  editable={!editing.busy} maxLength={ITEM_MAX} multiline
                  placeholder="What else should be checked?" placeholderTextColor={colors.muted} accessibilityLabel="New checklist item"
                  style={[s.input, { paddingVertical: 12 }]}
                />
                <Text style={[s.muted, { fontSize: 14 }]}>The office sees it at once and decides if it is required.</Text>
                {editing.message ? <Text style={{ fontSize: 15, color: AMBER.strong }} accessibilityLiveRegion="polite">{editing.message}</Text> : null}
                <Btn label={editing.busy ? 'Adding…' : 'Add'} busy={editing.busy} disabled={!online || editing.busy || text.trim().length === 0} onPress={() => { void submit(); }} />
                <Btn label="Cancel" secondary onPress={() => { setAdding(false); setText(''); editing.clearMessage(); }} />
              </View>
            ) : (
              <View style={{ marginTop: 12 }}>
                <Btn label="Add item" secondary disabled={!online} hint={online ? undefined : 'Needs a connection'} onPress={startAdd} />
              </View>
            )
          ) : null}
        </>
      ) : null}
    </BottomSheet>
  );
}
