// Thread composer (5.4 / 5.5): text, attach (camera / document scan / gallery / document), optional caption and a one-tap
// category chip. Send = outbox.enqueue() for each message; the thread shows it at once with 🕓.
// Gallery and document files are accepted exactly like camera files, with no mark and no block (D18).
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { attachState } from '../capture/context';
import { drafts } from '../capture/draft';
import { buildNewItems, fileCountLine, MAX_FILES_PER_MESSAGE, MAX_TEXT, NO_TASK_TEXT, type PreparedFile } from '../capture/item';
import { videoEngine } from '../media/native';
import { CaptureError, discardPrepared, preparePicked, prepareScanPage, type Picked } from '../capture/prepare';
import { ensureMediaLocationPermission } from '../capture/placeNative';
import { recorderAvailable } from '../recorder/runtime';
import { useCaptureContext } from '../capture/useCaptureContext';
import { scanner, type ScannedPage } from '../scan/native';
import { colors, radius, s, space, typo } from '../theme';
import { Icon, type IconName } from './Icon';
import { useOffline } from './OutboxProvider';
import { BottomSheet, haptic, PressableScale, useSnackbar } from './ux';

/** Picked-file list height before it scrolls (about four 44 px rows). */
const FILE_LIST_MAX_HEIGHT = 196;

const errorText = (e: unknown) => (e instanceof CaptureError ? e.message : 'This file could not be added. Please try again.');

export function Composer({ caseId, taskId, refreshKey }: { caseId: string; taskId?: string | null; refreshKey?: number }) {
  const router = useRouter();
  const { outbox, guardCapture, snapshot } = useOffline();
  const snackbar = useSnackbar();
  // a second tap before the first send finished does nothing (state updates are not synchronous)
  const sending = useRef(false);
  const { ctx } = useCaptureContext(caseId, taskId, refreshKey);
  const draft = useSyncExternalStore((cb) => drafts.subscribe(cb), () => drafts.get(caseId));
  const [menu, setMenu] = useState(false);
  const [preparing, setPreparing] = useState(0);
  const [busy, setBusy] = useState(false);
  const attach = attachState(ctx, NO_TASK_TEXT);

  async function addPrepared<T>(list: T[], prepare: (item: T, index: number) => Promise<PreparedFile>) {
    setPreparing((n) => n + list.length);
    const ok: PreparedFile[] = [];
    const errors = new Set<string>();
    for (const [i, p] of list.entries()) {
      try {
        ok.push(await prepare(p, i));
      } catch (e) {
        errors.add(errorText(e));
      } finally {
        setPreparing((n) => n - 1);
      }
    }
    drafts.addFiles(caseId, ok);
    if (errors.size > 0) snackbar.show({ message: `Some files were not added. ${[...errors].join(' ')}`, kind: 'warning' });
  }

  const addPicked = (list: Picked[]) => addPrepared(list, (p) => preparePicked(p, 'gallery'));

  /** The scanned pages join the picked files, so the operator can add a caption before Send. */
  async function scanDocument() {
    setMenu(false);
    if (!scanner || !guardCapture()) return;
    let pages: ScannedPage[];
    try {
      pages = await scanner.scan(MAX_FILES_PER_MESSAGE);
    } catch {
      Alert.alert(
        'Scanner not available',
        'The first scan on a phone needs internet. Connect and try again, or use Camera to take a photo of the document.',
      );
      return;
    }
    const capturedAt = new Date().toISOString();
    await addPrepared(pages, (page, i) => prepareScanPage(page, capturedAt, i + 1));
  }

  async function pickGallery() {
    setMenu(false);
    if (!guardCapture()) return;
    await ensureMediaLocationPermission(); // D79: Android 10+ hides gallery GPS without it
    const res = await ImagePicker.launchImageLibraryAsync({
      // D74: videos too when this build can compress them (src/media/native.ts)
      mediaTypes: videoEngine ? ['images', 'videos'] : ['images'], allowsMultipleSelection: true, selectionLimit: MAX_FILES_PER_MESSAGE, exif: true, quality: 1,
    });
    if (res.canceled) return;
    await addPicked(res.assets.map((a) => ({
      uri: a.uri, mimeType: a.mimeType, name: a.fileName, size: a.fileSize, width: a.width, height: a.height,
      exif: a.exif ?? null,
    })));
  }

  async function pickDocument() {
    setMenu(false);
    if (!guardCapture()) return;
    const res = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], multiple: true, copyToCacheDirectory: true });
    if (res.canceled) return;
    await addPicked(res.assets.map((a) => ({
      uri: a.uri, mimeType: a.mimeType, name: a.name, size: a.size, lastModified: a.lastModified,
    })));
  }

  function openCamera() {
    setMenu(false);
    if (attach.kind !== 'ready' || !guardCapture()) return;
    router.push({ pathname: '/camera', params: { caseId, taskId: attach.taskId } });
  }

  function openRecord() {
    setMenu(false);
    if (attach.kind !== 'ready') return;
    router.push({ pathname: '/record', params: { caseId, taskId: attach.taskId } });
  }

  async function removeFile(f: PreparedFile) {
    drafts.removeFile(caseId, f.sha256);
    await discardPrepared(f);
  }

  async function send() {
    if (sending.current) return;
    if (!outbox) {
      Alert.alert('One moment', 'The app is still starting. Please try again.');
      return;
    }
    const built = buildNewItems({
      caseId, taskId: attach.kind === 'ready' ? attach.taskId : null,
      text: draft.text, categoryCode: draft.files.length > 0 ? draft.categoryCode : null, files: draft.files,
    });
    if (!built.ok) {
      haptic.warning();
      Alert.alert('Not sent', built.message);
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      for (const item of built.items) {
        await outbox.enqueue(item);
        for (const f of item.files) drafts.removeFile(caseId, f.sha256); // queued: now owned by the outbox
      }
      drafts.sent(caseId);
      haptic.success();
      // online the bubble itself shows "Sending…"; offline say once that it is safe on the phone
      if (!snapshot.online) snackbar.show({ message: 'Queued · will send when online', kind: 'info', haptic: false });
    } catch {
      haptic.error();
      Alert.alert('Not saved', 'The message could not be saved on this phone. Please try again.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const canSend = !busy && preparing === 0 && (draft.text.trim().length > 0 || draft.files.length > 0);
  const chips = attach.kind === 'ready' ? ctx?.chips ?? [] : [];

  return (
    <View style={{ borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.card, paddingVertical: space.sm }}>
      {attach.kind !== 'ready' ? <Text style={[s.muted, { paddingHorizontal: 16, paddingBottom: 6 }]}>{attach.text}</Text> : null}
      {/* category chips only once files are attached: compact and wrapping, never cut off at the edge */}
      {chips.length > 0 && draft.files.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.md, paddingBottom: space.xs }} accessibilityLabel="Category">
          {chips.map((c) => {
            const on = draft.categoryCode === c.code;
            return (
              <PressableScale
                key={c.code} haptic="selection" scaleTo={0.96} hitSlop={6}
                onPress={() => drafts.update(caseId, { categoryCode: on ? null : c.code })}
                accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`Category ${c.name}`}
                style={{
                  minHeight: 36, paddingHorizontal: space.md, borderRadius: radius.chip, justifyContent: 'center', flexDirection: 'row',
                  alignItems: 'center', gap: space.xs, borderWidth: 1,
                  borderColor: on ? colors.action : colors.border, backgroundColor: on ? colors.actionTint : colors.card,
                }}
              >
                {on ? <Icon name="check" size={16} color={colors.action} /> : null}
                <Text style={[typo.secondary, { color: on ? colors.action : colors.text, fontWeight: on ? '600' : '400' }]}>{c.name}</Text>
              </PressableScale>
            );
          })}
        </View>
      ) : null}
      {draft.files.length > 0 || preparing > 0 ? (
        // gap 5: at most ~4 rows tall, then the list scrolls, so the caption box and Send stay visible
        <ScrollView style={{ maxHeight: FILE_LIST_MAX_HEIGHT, paddingHorizontal: 16, paddingTop: 6 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {draft.files.length > 3 ? <Text style={s.muted}>{fileCountLine(draft.files.length)}</Text> : null}
          {draft.files.map((f) => (
            <View key={f.sha256} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}>
              <Text style={[s.text, { flex: 1 }]} numberOfLines={1}>{f.original_filename ?? (f.evidence_type === 'document' ? 'Document' : f.evidence_type === 'video' ? 'Video' : 'Photo')}</Text>
              <Pressable onPress={() => void removeFile(f)} accessibilityRole="button" accessibilityLabel={`Remove ${f.original_filename ?? 'this file'}`} style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ fontSize: 22, color: colors.muted }}>×</Text>
              </Pressable>
            </View>
          ))}
          {preparing > 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 }} accessibilityLiveRegion="polite">
              <ActivityIndicator color={colors.primary} />
              <Text style={s.muted}>Preparing {preparing} {preparing === 1 ? 'file' : 'files'}…</Text>
            </View>
          ) : null}
        </ScrollView>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 8, paddingTop: 6, gap: 8 }}>
        {attach.kind === 'ready' ? (
          <PressableScale onPress={() => setMenu(true)} haptic="light" accessibilityRole="button" accessibilityLabel="Add photo or file"
            accessibilityHint="Camera, scan, gallery or a document" style={round(false)}>
            <Icon name="plus" color={colors.action} />
          </PressableScale>
        ) : null}
        <TextInput
          style={[s.input, { flex: 1, maxHeight: 140, paddingVertical: 12 }]}
          multiline maxLength={MAX_TEXT}
          placeholder={draft.files.length > 0 ? 'Add a caption (optional)' : 'Message'}
          placeholderTextColor={colors.muted}
          value={draft.text}
          onChangeText={(text) => drafts.update(caseId, { text })}
        />
        <PressableScale onPress={() => void send()} disabled={!canSend} haptic="light" accessibilityRole="button"
          accessibilityLabel={busy ? 'Saving' : preparing > 0 ? 'Preparing files' : 'Send'} accessibilityState={{ disabled: !canSend, busy: busy || preparing > 0 }}
          style={round(true, !canSend)}>
          {busy ? <ActivityIndicator color={colors.onAction} /> : <Icon name="send" color={colors.onAction} />}
        </PressableScale>
      </View>
      <BottomSheet visible={menu} onClose={() => setMenu(false)} title="Add to the message">
        <MenuRow icon="camera" label="Camera" hint="Take photos now" onPress={openCamera} />
        {recorderAvailable() ? <MenuRow icon="camera" label="Record audio or video" hint="Keeps recording in the background" onPress={openRecord} /> : null}
        {scanner ? <MenuRow icon="document" label="Scan document" hint="Flat, readable pages" onPress={() => void scanDocument()} /> : null}
        <MenuRow icon="upload" label="Photos from gallery" hint={`Up to ${MAX_FILES_PER_MESSAGE} at a time`} onPress={() => void pickGallery()} />
        <MenuRow icon="document" label="File (PDF or image)" hint="From the phone's files" onPress={() => void pickDocument()} />
        <MenuRow label="Cancel" onPress={() => setMenu(false)} muted />
      </BottomSheet>
    </View>
  );
}

function round(primary: boolean, disabled = false) {
  return {
    width: 52, height: 52, borderRadius: 26,
    alignItems: 'center' as const, justifyContent: 'center' as const,
    backgroundColor: primary ? colors.action : colors.actionTint, opacity: disabled ? 0.4 : 1,
  };
}

function MenuRow({ icon, label, hint, onPress, muted }: { icon?: IconName; label: string; hint?: string; onPress: () => void; muted?: boolean }) {
  return (
    <PressableScale
      onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
      style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 8, justifyContent: muted ? 'center' : 'flex-start' }}
    >
      {icon ? <View style={{ width: 40, alignItems: 'center' }}><Icon name={icon} color={colors.action} /></View> : null}
      <View style={{ flex: muted ? undefined : 1 }}>
        <Text style={[s.text, { fontWeight: muted ? '400' : '600' }, muted && { color: colors.muted }]}>{label}</Text>
        {hint ? <Text style={[s.muted, { fontSize: 14 }]}>{hint}</Text> : null}
      </View>
    </PressableScale>
  );
}
