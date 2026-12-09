// D83: the selection bar, the "Make a PDF" sheet and the "Making PDF..." rows (spec:
// docs/21-images-and-pdfs/E-compiled-pdf.md). Logic: src/pdfs.
import { useState } from 'react';
import { ActivityIndicator, Image, Text, TextInput, View } from 'react-native';
import { checkPdfName, move, PDF_MAX_PHOTOS, PDF_NAME_MAX, selectedText } from '../../pdfs/selection';
import type { PdfRow } from '../../pdfs/rows';
import type { ThreadFile } from '../../thread/model';
import { colors, space, typo } from '../../theme';
import { BottomBar, Button, IconButton } from '../kit';
import { BottomSheet, PressableScale } from '../ux';
import { useImageUri } from './useImageUri';

/** Replaces the composer while photos are being chosen. */
export function PdfSelectionBar({ count, onCancel, onCreate }: { count: number; onCancel: () => void; onCreate: () => void }) {
  return (
    <BottomBar>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <IconButton name="cross" accessibilityLabel="Stop choosing photos" onPress={onCancel} />
        <View style={{ flexShrink: 1 }}>
          <Text style={typo.bodyStrong} accessibilityLiveRegion="polite">{selectedText(count)}</Text>
          <Text style={typo.meta}>{count >= PDF_MAX_PHOTOS ? PDF_MAX_PHOTOS + ' photos is the most' : 'Tap photos in page order'}</Text>
        </View>
      </View>
      <Button label="Create PDF" onPress={onCreate} disabled={count === 0} />
    </BottomBar>
  );
}

function Thumb({ f, online }: { f: ThreadFile; online: boolean }) {
  const img = useImageUri(f, 'thumb', online);
  return (
    <View style={{ width: 48, height: 48, borderRadius: 6, overflow: 'hidden', backgroundColor: colors.track, alignItems: 'center', justifyContent: 'center' }}>
      {img.uri ? <Image source={{ uri: img.uri }} style={{ width: 48, height: 48 }} resizeMode="cover" resizeMethod="resize" onError={img.onError} />
        : img.loading ? <ActivityIndicator color={colors.text3} /> : null}
    </View>
  );
}

export interface PdfSheetItem { id: string; description: string }

/** Name, checklist item and page order; "Make PDF" saves the request on the phone. */
export function PdfSheet({ visible, selected, files, items, preselectedItem, online, onChangeOrder, onClose, onSubmit }: {
  visible: boolean;
  selected: readonly string[];
  files: ReadonlyMap<string, ThreadFile>;
  items: readonly PdfSheetItem[];
  preselectedItem: string | null;
  online: boolean;
  onChangeOrder: (ids: string[]) => void;
  onClose: () => void;
  /** resolves to an error text, or null when saved */
  onSubmit: (title: string, itemId: string | null) => Promise<string | null>;
}) {
  const [name, setName] = useState(String());
  const [item, setItem] = useState<string | null>(preselectedItem);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // opening the sheet starts from the pre-selected item (state adjusted during render, not in an effect)
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setItem(preselectedItem);
      setError(null);
    }
  }
  const submit = async () => {
    const why = checkPdfName(name);
    if (why) { setError(why); return; }
    setBusy(true);
    const e = await onSubmit(name, item);
    setBusy(false);
    if (e) setError(e);
    else setName(String());
  };
  const n = selected.length;
  const footer = (
    <View style={{ flexDirection: 'row', gap: space.md }}>
      <Button label="Cancel" variant="secondary" onPress={onClose} flex />
      <Button label="Make PDF" onPress={() => { void submit(); }} busy={busy} disabled={n === 0} flex />
    </View>
  );
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Make a PDF" footer={footer}>
      <Text style={typo.meta}>{n === 1 ? '1 photo, one per page' : n + ' photos, one per page'}{online ? null : ' · saved on this phone until you are online'}</Text>
      <Text style={[typo.bodyStrong, { marginTop: space.lg }]}>Name</Text>
      <TextInput
        value={name} onChangeText={(t) => { setName(t); if (error) setError(null); }} placeholder="e.g. RC copy, Claim form"
        maxLength={PDF_NAME_MAX + 20} autoFocus returnKeyType="done" onSubmitEditing={() => { void submit(); }}
        accessibilityLabel="PDF name"
        style={{ minHeight: 48, borderWidth: 1, borderColor: error ? colors.error : colors.border, borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: colors.text, marginTop: space.sm }}
      />
      {error ? <Text style={[typo.secondary, { color: colors.error, marginTop: 4 }]} accessibilityLiveRegion="polite">{error}</Text> : null}
      {items.length > 0 ? (
        <>
          <Text style={[typo.bodyStrong, { marginTop: space.lg }]}>Checklist item</Text>
          {[{ id: null as string | null, description: 'No item' }, ...items].map((it) => {
            const on = it.id === item;
            return (
              <PressableScale
                key={it.id ?? 'none'} onPress={() => setItem(it.id)} scaleTo={1} accessibilityRole="radio" accessibilityState={{ checked: on }}
                style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 }}
              >
                <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? colors.primary : colors.text3, alignItems: 'center', justifyContent: 'center' }}>
                  {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary }} /> : null}
                </View>
                <Text style={[typo.body, { flex: 1 }]} numberOfLines={2}>{it.description}</Text>
              </PressableScale>
            );
          })}
        </>
      ) : null}
      <Text style={[typo.bodyStrong, { marginTop: space.lg }]}>Page order</Text>
      {selected.map((id, i) => (
        <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 }}>
          {files.get(id) ? <Thumb f={files.get(id) as ThreadFile} online={online} /> : <View style={{ width: 48, height: 48, borderRadius: 6, backgroundColor: colors.track }} />}
          <Text style={[typo.body, { flex: 1 }]}>{'Page ' + (i + 1)}</Text>
          <IconButton name="chevron-up" accessibilityLabel={'Move page ' + (i + 1) + ' up'} onPress={() => onChangeOrder(move(selected, id, -1))} />
          <IconButton name="chevron-down" accessibilityLabel={'Move page ' + (i + 1) + ' down'} onPress={() => onChangeOrder(move(selected, id, 1))} />
          <Button label="Remove" variant="quiet" small onPress={() => onChangeOrder(selected.filter((x) => x !== id))} />
        </View>
      ))}
    </BottomSheet>
  );
}

/** One row per PDF being made / failed, at the end of the thread (own side). */
export function PdfRows({ rows, online, onRetry, onRemove }: {
  rows: readonly PdfRow[]; online: boolean; onRetry: (jobId: string) => void; onRemove: (clientRequestId: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <View style={{ paddingHorizontal: space.gutter, paddingBottom: space.sm, gap: space.sm }}>
      {rows.map((r) => (
        <View key={r.key} style={{ alignSelf: 'flex-end', maxWidth: '88%', backgroundColor: colors.card, borderWidth: 1, borderColor: r.state === 'failed' || r.state === 'held' ? colors.error : colors.border, borderRadius: 14, padding: 12, gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text style={{ fontSize: 22 }}>{'📄'}</Text>
            <View style={{ flexShrink: 1 }}>
              <Text style={typo.bodyStrong} numberOfLines={1}>{r.title}</Text>
              <Text style={typo.meta} accessibilityLiveRegion="polite">{r.pages ? (r.pages === 1 ? '1 page · ' : r.pages + ' pages · ') : null}{r.text}</Text>
            </View>
            {r.state === 'making' ? <ActivityIndicator color={colors.text3} /> : null}
          </View>
          {r.retryJobId || r.removeId ? (
            <View style={{ flexDirection: 'row', gap: space.sm, justifyContent: 'flex-end' }}>
              {r.removeId ? <Button label="Remove" variant="quiet" small onPress={() => onRemove(r.removeId as string)} /> : null}
              {r.retryJobId ? <Button label="Try again" variant="secondary" small disabled={!online} onPress={() => onRetry(r.retryJobId as string)} /> : null}
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}
