// Checklist tab of the case screen (docs/16, D41, D57): NEEDED (required first, then optional) with "Shoot" per item,
// DONE with the files that ticked it, and "Add item" (online only, never queued). Ticks come from the server once the
// files are labelled and matched; between capture and the tick each item says "N photos sent · checking".
// Text and decisions: src/ui-logic/caseScreen.ts (groupChecklist, captureLine, doneThumbs), checklistEdit.ts.
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Image, ScrollView, Text, TextInput, View } from 'react-native';
import type { ThreadFile } from '../../thread/model';
import { colors, radius, s, size, space, tones, typo } from '../../theme';
import { doneThumbs, type ChecklistGroups, type ItemRow } from '../../ui-logic/caseScreen';
import { ITEM_MAX } from '../../ui-logic/checklistEdit';
import type { ChecklistRow, Tone } from '../../ui-logic/offline';
import { Icon } from '../Icon';
import { haptic, PressableScale, Skeleton, ThemedRefreshControl, useFieldChain, useReducedMotion } from '../ux';
import { SheetNoteView, useSheetNote } from '../thread/fx';
import { useImageUri } from '../thread/useImageUri';
import { StatusChip } from './bits';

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

const THUMB = 44;

/** ○ to shoot, ◷ files on the way, ✓ done (pops once when it turns done while shown). */
function Mark({ state }: { state: ItemRow['state'] }) {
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
  const done = state === 'done';
  return (
    <Animated.View
      accessibilityLabel={done ? 'Done' : state === 'pending' ? 'Files on the way' : 'Not done yet'}
      style={{
        width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: -2,
        backgroundColor: done ? tones.done.fg : colors.card, borderWidth: done ? 0 : 2,
        borderColor: state === 'pending' ? colors.action : colors.text3, transform: [{ scale: v }],
      }}
    >
      {done ? <Icon name="check" size={18} color={colors.onAction} /> : state === 'pending' ? <Icon name="clock" size={16} color={colors.action} /> : null}
    </Animated.View>
  );
}

const Thumb = memo(function Thumb({ f, online, more, onPress }: { f: ThreadFile; online: boolean; more: number; onPress: () => void }) {
  const img = useImageUri(f, 'thumb', online);
  return (
    <PressableScale
      onPress={onPress} scaleTo={0.95} accessibilityRole="imagebutton" accessibilityLabel={more > 0 ? `${f.name} and ${more} more` : f.name}
      style={{ width: THUMB, height: THUMB, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: colors.track }}
    >
      {img.uri ? (
        <Image source={{ uri: img.uri }} style={{ width: THUMB, height: THUMB }} resizeMode="cover" resizeMethod="resize" onError={img.onError} fadeDuration={0} />
      ) : img.loading ? <ActivityIndicator style={{ flex: 1 }} color={colors.text3} /> : null}
      {more > 0 ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(16,24,40,0.55)', alignItems: 'center', justifyContent: 'center' }}>
          <Text style={[typo.chip, { color: colors.onAction, fontSize: 15 }]}>+{more}</Text>
        </View>
      ) : null}
    </PressableScale>
  );
});

function QuietButton({ label, onPress, danger, disabled }: { label: string; onPress: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <PressableScale
      onPress={onPress} disabled={disabled} scaleTo={1} accessibilityRole="button" accessibilityLabel={label}
      style={{ minHeight: size.touch, justifyContent: 'center', paddingHorizontal: space.sm, opacity: disabled ? 0.5 : 1 }}
    >
      <Text style={[typo.bodyStrong, { color: danger ? tones.late.fg : colors.action }]}>{label}</Text>
    </PressableScale>
  );
}

function NeededRow({ r, first, canCapture, online, busy, info, onShoot, onRemove }: {
  r: ItemRow; first: boolean; canCapture: boolean; online: boolean; busy: boolean;
  info: { addedByYou: boolean; removable: boolean }; onShoot: () => void; onRemove: () => void;
}) {
  return (
    <View style={{ paddingHorizontal: space.cardPad, paddingVertical: space.md, borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.md }}>
        <Mark state={r.state} />
        <View style={{ flex: 1, gap: space.xs }}>
          <Text style={typo.body}>{r.text}</Text>
          {r.required || info.addedByYou ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
              {r.required ? <StatusChip text="REQUIRED" tone="warning" /> : null}
              {info.addedByYou ? <Text style={typo.meta}>Added by you</Text> : null}
            </View>
          ) : null}
          {r.capture.text ? <Text style={typo.meta} accessibilityLiveRegion="polite">{r.capture.text}</Text> : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: space.sm, marginTop: space.sm }}>
        {info.removable ? <QuietButton label="Remove" danger disabled={busy || !online} onPress={onRemove} /> : null}
        {canCapture ? (
          <PressableScale
            onPress={onShoot} haptic="light" accessibilityRole="button" accessibilityLabel={`Shoot ${r.text}`} accessibilityHint="Opens the camera for this item"
            style={{
              minHeight: size.secondary, paddingHorizontal: space.lg, borderRadius: radius.button, flexDirection: 'row', alignItems: 'center', gap: space.sm,
              backgroundColor: colors.card, borderWidth: 1.5, borderColor: colors.action,
            }}
          >
            <Icon name="camera" size={size.iconSmall} color={colors.action} />
            <Text style={[typo.button, { color: colors.action }]}>Shoot</Text>
          </PressableScale>
        ) : null}
      </View>
    </View>
  );
}

function DoneRow({ r, first, evidenceCount, images, online, onOpen }: {
  r: ItemRow; first: boolean; evidenceCount: number; images: readonly ThreadFile[]; online: boolean;
  onOpen: (images: ThreadFile[], index: number) => void;
}) {
  const t = doneThumbs(r, evidenceCount, images);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.row, paddingHorizontal: space.cardPad, paddingVertical: space.sm, borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }}>
      <Mark state="done" />
      <Text style={[typo.body, { flex: 1 }]}>{r.text}</Text>
      {t.shown.length > 0 ? (
        <View style={{ flexDirection: 'row', gap: space.xs }}>
          {t.shown.map((f, i) => (
            <Thumb key={f.key} f={f} online={online} more={i === t.shown.length - 1 ? t.more : 0} onPress={() => onOpen(t.shown, i)} />
          ))}
        </View>
      ) : t.count > 0 ? (
        <Text style={typo.meta}>{t.count} {t.count === 1 ? 'file' : 'files'}</Text>
      ) : null}
    </View>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ marginTop: space.section }}>
      <Text style={[typo.label, { marginHorizontal: space.gutter, marginBottom: space.sm }]} accessibilityRole="header">{label}</Text>
      <View style={{ marginHorizontal: space.gutter, borderRadius: radius.card, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
        {children}
      </View>
    </View>
  );
}

export function ChecklistTab({
  groups, rows, loading, online, canCapture, freshness, images, editing, refreshing, onRefresh, onShoot, onOpenImages,
}: {
  groups: ChecklistGroups;
  /** server rows (evidence_count for done items) */
  rows: readonly ChecklistRow[];
  loading: boolean;
  online: boolean;
  /** an open task to shoot for */
  canCapture: boolean;
  freshness: { text: string; tone: Tone };
  /** the thread's images (thumbnails of done items) */
  images: readonly ThreadFile[];
  editing: ChecklistEditing;
  refreshing: boolean;
  onRefresh: () => void;
  onShoot: (r: ItemRow) => void;
  onOpenImages: (images: ThreadFile[], index: number) => void;
}) {
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [offlineNote, setOfflineNote] = useState(false);
  const note = useSheetNote();
  // keyboard Done on the item text adds it (one field: the operator RPC takes no "required" flag, the office sets it)
  const chain = useFieldChain({ count: 1, lastKey: 'done', onSubmit: () => { void submit(); } });
  const count = new Map(rows.map((r) => [r.checklist_item_id, r.evidence_count]));
  const empty = groups.needed.length === 0 && groups.done.length === 0;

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
      note.show('Item added · the office sees it now', 'success');
    } else {
      haptic.error();
    }
  }

  async function remove(id: string, label: string) {
    if (!online) { setOfflineNote(true); haptic.warning(); return; }
    if (await editing.onRemove(id, label)) note.show('Item removed', 'success');
  }

  if (loading && empty) {
    return (
      <View style={{ padding: space.gutter, gap: space.md }} accessibilityLabel="Loading the checklist" accessibilityRole="progressbar">
        <Skeleton width="40%" height={14} style={{ marginTop: space.lg }} />
        <Skeleton width="100%" height={96} />
        <Skeleton width="100%" height={96} />
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: space.section }} keyboardShouldPersistTaps="handled"
      refreshControl={<ThemedRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      {freshness.tone === 'amber' ? <Text style={[typo.meta, { color: tones.needs.fg, marginHorizontal: space.gutter, marginTop: space.md }]}>{freshness.text}</Text> : null}
      {empty ? (
        <Text style={[typo.secondary, { marginHorizontal: space.gutter, marginTop: space.section }]}>
          The office has not set a checklist for this case yet. Take photos below or send a message.
        </Text>
      ) : null}
      {groups.needed.length > 0 ? (
        <Section label="Needed">
          {groups.needed.map((r, i) => (
            <NeededRow
              key={r.id} r={r} first={i === 0} canCapture={canCapture} online={online} busy={editing.busy} info={editing.rowInfo(r.id)}
              onShoot={() => onShoot(r)} onRemove={() => { void remove(r.id, r.text); }}
            />
          ))}
        </Section>
      ) : null}
      {groups.done.length > 0 ? (
        <Section label="Done">
          {groups.done.map((r, i) => (
            <DoneRow key={r.id} r={r} first={i === 0} evidenceCount={count.get(r.id) ?? 0} images={images} online={online} onOpen={onOpenImages} />
          ))}
        </Section>
      ) : null}
      <View style={{ marginHorizontal: space.gutter, marginTop: space.md }}>
        <SheetNoteView note={note.note} />
        {(offlineNote || (!online && adding)) && editing.canAdd ? (
          <View accessibilityLiveRegion="polite" style={{ marginTop: space.sm, padding: space.md, borderRadius: radius.button, backgroundColor: tones.needs.bg, borderWidth: 1, borderColor: tones.needs.border }}>
            <Text style={[typo.body, { color: tones.needs.fg }]}>You are offline. Adding or removing items needs a connection; nothing is saved for later.</Text>
          </View>
        ) : null}
        {editing.message ? <Text style={[typo.secondary, { color: tones.needs.fg, marginTop: space.sm }]} accessibilityLiveRegion="polite">{editing.message}</Text> : null}
        {editing.canAdd ? (
          adding ? (
            <View style={{ marginTop: space.sm, gap: space.sm }}>
              <TextInput
                {...chain.props(0)}
                value={text} autoFocus
                onChangeText={(t) => { setText(t); if (editing.message) editing.clearMessage(); }}
                editable={!editing.busy} maxLength={ITEM_MAX} multiline
                placeholder="What else should be checked?" placeholderTextColor={colors.text3} accessibilityLabel="New checklist item"
                style={[s.input, { paddingVertical: 12 }]}
              />
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm }}>
                <QuietButton label="Cancel" onPress={() => { setAdding(false); setText(''); editing.clearMessage(); }} />
                <PressableScale
                  onPress={() => { void submit(); }} disabled={!online || editing.busy || text.trim().length === 0} haptic="light"
                  accessibilityRole="button" accessibilityLabel="Add" accessibilityState={{ busy: editing.busy }}
                  style={{
                    minHeight: size.secondary, paddingHorizontal: space.xl, borderRadius: radius.button, alignItems: 'center', justifyContent: 'center',
                    flexDirection: 'row', gap: space.sm, backgroundColor: colors.action,
                    opacity: !online || editing.busy || text.trim().length === 0 ? 0.45 : 1,
                  }}
                >
                  {editing.busy ? <ActivityIndicator color={colors.onAction} /> : null}
                  <Text style={[typo.button, { color: colors.onAction }]}>{editing.busy ? 'Adding…' : 'Add'}</Text>
                </PressableScale>
              </View>
            </View>
          ) : (
            <PressableScale
              onPress={startAdd} scaleTo={1} accessibilityRole="button" accessibilityLabel="Add item"
              accessibilityHint={online ? 'The office sees it at once' : 'Needs a connection'}
              style={{ minHeight: size.touch, flexDirection: 'row', alignItems: 'center', gap: space.sm, alignSelf: 'flex-start', opacity: online ? 1 : 0.5 }}
            >
              <Icon name="plus" size={size.iconSmall} color={colors.action} />
              <Text style={[typo.bodyStrong, { color: colors.action }]}>Add item</Text>
            </PressableScale>
          )
        ) : null}
      </View>
    </ScrollView>
  );
}
