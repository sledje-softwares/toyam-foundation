// Checklist tab of the case screen (docs/16, D41, D57): REQUIRED, OPTIONAL and DONE sections of the shown task's items
// (required-ness is said once, by the section), one line per item (○ | text + capture state | Shoot), DONE with the files
// that ticked it, and "Add item" (online only, never queued). Ticks come from the server once the files are labelled and
// matched; between capture and the tick each item says "N photos sent · checking". The task card (`header`) scrolls
// away with the list; the tabs (`tabs`) stay pinned at the top.
// Text and decisions: src/ui-logic/caseScreen.ts (groupChecklist, captureLine, doneThumbs), checklistEdit.ts.
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Image, ScrollView, Text, TextInput, View } from 'react-native';
import type { ThreadFile } from '../../thread/model';
import { colors, hairline, radius, s, space, tones, typo } from '../../theme';
import { doneThumbs, photoCountText, type ChecklistGroups, type ItemRow } from '../../ui-logic/caseScreen';
import { ITEM_MAX } from '../../ui-logic/checklistEdit';
import type { ChecklistRow, Tone } from '../../ui-logic/offline';
import { Icon } from '../Icon';
import { haptic, PressableScale, Skeleton, ThemedRefreshControl, useFieldChain, useReducedMotion } from '../ux';
import { SheetNoteView, useSheetNote } from '../thread/fx';
import { useImageUri } from '../thread/useImageUri';
import { Button, Card, SectionLabel } from '../kit';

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
const MARK = 24;
/** one-line row: 24 dp mark | text (+ muted state line) | 40 dp Shoot; ~64 dp tall */
const ROW_MIN = 64;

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
        width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: 'center', justifyContent: 'center',
        backgroundColor: done ? tones.done.fg : colors.card, borderWidth: done ? 0 : 2,
        borderColor: state === 'pending' ? colors.action : colors.text3, transform: [{ scale: v }],
      }}
    >
      {done ? <Icon name="check" size={16} color={colors.onAction} /> : state === 'pending' ? <Icon name="clock" size={14} color={colors.action} /> : null}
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
  return <Button label={label} variant="quiet" tone={danger ? 'danger' : undefined} disabled={disabled} onPress={onPress} />;
}

function NeededRow({ r, first, canCapture, online, busy, info, onShoot, onRemove }: {
  r: ItemRow; first: boolean; canCapture: boolean; online: boolean; busy: boolean;
  info: { addedByYou: boolean; removable: boolean }; onShoot: () => void; onRemove: () => void;
}) {
  const sub = [r.capture.text, info.addedByYou ? 'Added by you' : null].filter(Boolean).join(' · ');
  return (
    <View
      style={{
        flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: ROW_MIN,
        paddingHorizontal: space.cardPad, paddingVertical: space.sm + 2, borderTopWidth: first ? 0 : hairline, borderTopColor: colors.border,
      }}
    >
      <Mark state={r.state} />
      <View style={{ flex: 1 }}>
        <Text style={typo.body} numberOfLines={2}>{r.text}</Text>
        {sub || info.removable ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: space.sm }}>
            {sub ? <Text style={typo.meta} numberOfLines={1} accessibilityLiveRegion="polite">{sub}</Text> : null}
            {info.removable ? (
              <PressableScale
                onPress={onRemove} disabled={busy || !online} scaleTo={1} hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
                accessibilityLabel={`Remove ${r.text}`} accessibilityHint={online ? 'Asks first' : 'Needs a connection'}
              >
                <Text style={[typo.meta, { color: tones.late.fg, fontWeight: '600' }]}>Remove</Text>
              </PressableScale>
            ) : null}
          </View>
        ) : null}
      </View>
      {canCapture ? (
        <Button
          label="Shoot" icon="camera" variant="secondary" small haptic="light" onPress={onShoot}
          accessibilityLabel={`Shoot ${r.text}`} accessibilityHint="Opens the camera for this item"
        />
      ) : null}
    </View>
  );
}

function DoneRow({ r, first, evidenceCount, images, online, canCapture, onOpen, onShoot }: {
  r: ItemRow; first: boolean; evidenceCount: number; images: readonly ThreadFile[]; online: boolean; canCapture: boolean;
  onOpen: (images: ThreadFile[], index: number) => void; onShoot: () => void;
}) {
  const t = doneThumbs(r, evidenceCount, images);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: ROW_MIN, paddingHorizontal: space.cardPad, paddingVertical: space.sm, borderTopWidth: first ? 0 : hairline, borderTopColor: colors.border }}>
      <Mark state="done" />
      <View style={{ flex: 1 }}>
        <Text style={typo.body} numberOfLines={2}>{r.text}</Text>
        {t.count > 0 ? <Text style={typo.meta}>{photoCountText(t.count)}</Text> : null}
      </View>
      {t.shown.length > 0 ? (
        <View style={{ flexDirection: 'row', gap: space.xs }}>
          {t.shown.map((f, i) => (
            <Thumb key={f.key} f={f} online={online} more={i === t.shown.length - 1 ? t.more : 0} onPress={() => onOpen(t.shown, i)} />
          ))}
        </View>
      ) : null}
      {canCapture ? (
        <Button
          label="Add" icon="camera" variant="secondary" small haptic="light" onPress={onShoot}
          accessibilityLabel={`Add more to ${r.text}`} accessibilityHint="Opens the camera for this item"
        />
      ) : null}
    </View>
  );
}

/** Section label carries no count (the task card says "0 of 7 · 5 required left" once). */
function Section({ label, first, children }: { label: string; first: boolean; children: ReactNode }) {
  return (
    <View style={{ marginTop: first ? space.md : space.section, marginHorizontal: space.gutter }}>
      <SectionLabel>{label}</SectionLabel>
      <Card padded={false}>{children}</Card>
    </View>
  );
}

export function ChecklistTab({
  header, tabs, groups, rows, loading, online, canCapture, freshness, images, editing, refreshing, onRefresh, onShoot, onOpenImages,
}: {
  /** scrolls away with the list (task card) */
  header?: ReactNode;
  /** pinned at the top while the list scrolls (the Checklist / Messages tabs) */
  tabs: ReactNode;
  groups: ChecklistGroups;
  /** the shown task's server rows (evidence_count for done items) */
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

  const sections: { label: string; rows: ItemRow[] }[] = [
    { label: 'Required', rows: groups.required },
    { label: 'Optional', rows: groups.optional },
  ].filter((x) => x.rows.length > 0);

  return (
    <ScrollView
      style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: space.section }} keyboardShouldPersistTaps="handled"
      stickyHeaderIndices={[1]}
      refreshControl={<ThemedRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View>{header}</View>
      {/* sticky: solid screen colour so the list passes under it */}
      <View style={{ backgroundColor: colors.screen, paddingHorizontal: space.gutter, paddingTop: space.md, paddingBottom: space.xs }}>{tabs}</View>
      {loading && empty ? (
        <View style={{ padding: space.gutter, gap: space.md }} accessibilityLabel="Loading the checklist" accessibilityRole="progressbar">
          <Skeleton width="40%" height={14} style={{ marginTop: space.sm }} />
          <Skeleton width="100%" height={64} />
          <Skeleton width="100%" height={64} />
        </View>
      ) : (
        <View>
          {freshness.tone === 'amber' ? <Text style={[typo.meta, { color: tones.needs.fg, marginHorizontal: space.gutter, marginTop: space.md }]}>{freshness.text}</Text> : null}
          {empty ? (
            <Text style={[typo.secondary, { marginHorizontal: space.gutter, marginTop: space.section }]}>
              The office has not set a checklist for this task. Take photos below or send a message.
            </Text>
          ) : null}
          {sections.map((sec, si) => (
            <Section key={sec.label} label={sec.label} first={si === 0}>
              {sec.rows.map((r, i) => (
                <NeededRow
                  key={r.id} r={r} first={i === 0} canCapture={canCapture} online={online} busy={editing.busy} info={editing.rowInfo(r.id)}
                  onShoot={() => onShoot(r)} onRemove={() => { void remove(r.id, r.text); }}
                />
              ))}
            </Section>
          ))}
          {groups.done.length > 0 ? (
            <Section label="Done" first={sections.length === 0}>
              {groups.done.map((r, i) => (
                <DoneRow key={r.id} r={r} first={i === 0} evidenceCount={count.get(r.id) ?? 0} images={images} online={online} canCapture={canCapture} onOpen={onOpenImages} onShoot={() => onShoot(r)} />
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
                    <Button
                      label={editing.busy ? 'Adding…' : 'Add'} compact busy={editing.busy} haptic="light"
                      disabled={!online || editing.busy || text.trim().length === 0} onPress={() => { void submit(); }}
                    />
                  </View>
                </View>
              ) : (
                <Button
                  label="Add item" icon="plus" variant="quiet" disabled={!online} onPress={startAdd}
                  accessibilityHint={online ? 'The office sees it at once' : 'Needs a connection'}
                />
              )
            ) : null}
          </View>
        </View>
      )}
    </ScrollView>
  );
}
