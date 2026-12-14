// D85 cards screen (docs/22 "Screens → Field app"). The FE's moment: a new joiner, first days, at the office or at
// home, phone in one hand, maybe weak signal. Question: "Which card photos does the office still need from me?"
// One primary action: Take photo for the next card that needs one (a "send again" first).
//   consent line (above the slots, as the spec words it)
//   three slots: preview · card name · status (Not sent yet / Sent / Checking / Accepted / Send again: <reason>)
//                Take photo (camera with a card frame) · From gallery, only while that card needs a photo
//   after all three: one line saying who acts next
// Online only (not the case outbox): JPEG ≤ 2048 px + SHA-256 on the phone, device OCR before the upload,
// record_fe_id_photo then record_fe_id_ocr; tried again while the screen is open (src/joining/flow.ts).
import * as ImagePicker from 'expo-image-picker';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, Text, View } from 'react-native';
import { useAuth } from '../../src/auth';
import { fileLink, joiningServer } from '../../src/joining/api';
import { asJoiningError } from '../../src/joining/errors';
import { CARD_PASSES, CARD_TARGET_BYTES, checkCardPhoto } from '../../src/joining/files';
import { newCardJob, runWithRetry, sendCard } from '../../src/joining/flow';
import { clearFolder, preparePhoto, PrepareError, readCard } from '../../src/joining/native';
import type { CardKind } from '../../src/joining/types';
import { useJoining } from '../../src/joining/useJoining';
import { CONSENT_LINE, nextSlot, type SlotView } from '../../src/joining/view';
import { newUuid } from '../../src/outbox/runtime';
import { JoiningCamera, type ShotSource } from '../../src/ui/joining/JoiningCamera';
import { Button, Card, Chip, EmptyState, Icon, SkeletonList, colors, radius, space, tones, typo, useSnackbar } from '../../src/ui/ux';

type Sending = { phase: 'preparing' | 'sending'; localUri: string; note: string | null } | { phase: 'failed'; localUri: string | null; note: string };

export default function JoiningCards() {
  const router = useRouter();
  const snackbar = useSnackbar();
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  const j = useJoining(true);
  const [sending, setSending] = useState<Partial<Record<CardKind, Sending>>>({});
  const [camera, setCamera] = useState<SlotView | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const open = useRef(true);
  const asked = useRef(new Set<string>());

  // the card photos stay on the phone only while this screen sends them
  useEffect(() => {
    open.current = true;
    void clearFolder('cards');
    return () => {
      open.current = false;
      void clearFolder('cards');
    };
  }, []);

  const slots = j.view?.slots ?? [];
  const next = nextSlot(slots.filter((s) => !sending[s.kind] || sending[s.kind]!.phase === 'failed'));

  // previews of photos already on the server (300 s links; asked once per photo while the screen is open)
  useEffect(() => {
    for (const s of slots) {
      const id = s.photoId;
      if (!id || asked.current.has(id)) continue;
      asked.current.add(id);
      fileLink('id_photo', id, false).then(
        (url) => { if (open.current) setLinks((l) => ({ ...l, [id]: url })); },
        () => { asked.current.delete(id); },
      );
    }
  }, [slots]);

  const set = (kind: CardKind, v: Sending | null) =>
    setSending((cur) => {
      const n = { ...cur };
      if (v) n[kind] = v;
      else delete n[kind];
      return n;
    });

  async function send(kind: CardKind, src: ShotSource) {
    if (!uid) return;
    set(kind, { phase: 'preparing', localUri: src.uri, note: null });
    let job;
    try {
      const photo = await preparePhoto(src, CARD_PASSES, CARD_TARGET_BYTES, 'cards');
      const g = checkCardPhoto(photo.mime, photo.size);
      if (!g.ok) throw new PrepareError(g.message);
      set(kind, { phase: 'preparing', localUri: photo.uri, note: null });
      job = newCardJob(kind, photo, await readCard(photo.uri), newUuid());
    } catch (e) {
      set(kind, { phase: 'failed', localUri: null, note: e instanceof PrepareError ? e.message : 'This photo could not be prepared. Please take it again.' });
      return;
    }
    const localUri = job.photo.uri;
    set(kind, { phase: 'sending', localUri, note: null });
    try {
      await runWithRetry(() => sendCard(joiningServer, uid, job), {
        isOpen: () => open.current,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        onRetry: (e) => { if (open.current) set(kind, { phase: 'sending', localUri, note: e.message }); },
      });
      if (!open.current) return;
      await j.reload();
      set(kind, null);
      snackbar.show({ message: 'Photo sent', kind: 'success' });
    } catch (e) {
      if (!open.current) return;
      const err = asJoiningError(e);
      if (err.code === 'photo_not_needed') {
        await j.reload();
        set(kind, null);
        snackbar.show({ message: err.message, kind: 'info' });
        return;
      }
      set(kind, { phase: 'failed', localUri, note: err.message });
    }
  }

  async function fromGallery(slot: SlotView) {
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: false, quality: 1 });
    if (res.canceled || !res.assets[0]) return;
    const a = res.assets[0];
    void send(slot.kind, { uri: a.uri, width: a.width, height: a.height });
  }

  const busy = Object.values(sending).some((s) => s && s.phase !== 'failed');

  if (!j.loaded) {
    return (
      <View style={{ flex: 1, paddingTop: space.lg }}>
        <Stack.Screen options={{ title: 'Aadhaar and PAN' }} />
        <SkeletonList count={3} />
      </View>
    );
  }
  if (!j.view) {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title: 'Aadhaar and PAN' }} />
        <EmptyState icon="wifi-off" title="Could not load your documents" body="Joining documents need a signal." actionLabel="Try again" onAction={() => void j.reload()} />
      </View>
    );
  }

  const v = j.view;
  const allIn = slots.every((s) => !s.canSend) && !busy;
  const footer = v.phase === 'wait_details' ? 'All three are accepted. The office is preparing your agreement.'
    : allIn && slots.some((s) => s.state !== 'accepted') ? 'The office is checking your cards. You will see the result here.' : null;

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title: 'Aadhaar and PAN' }} />
      <ScrollView contentContainerStyle={{ padding: space.gutter, gap: space.md, paddingBottom: space.xxxl }}>
        <Text style={typo.secondary}>{CONSENT_LINE}</Text>
        {slots.map((s) => (
          <Slot
            key={s.kind} slot={s} sending={sending[s.kind] ?? null} preview={s.photoId ? links[s.photoId] ?? null : null}
            primary={next?.kind === s.kind}
            onCamera={() => setCamera(s)} onGallery={() => void fromGallery(s)}
          />
        ))}
        {footer ? (
          <View style={{ flexDirection: 'row', gap: space.sm, paddingTop: space.sm }}>
            <Icon name={v.phase === 'wait_details' ? 'check' : 'clock'} size={20} color={v.phase === 'wait_details' ? tones.done.fg : colors.text2} />
            <Text style={[typo.body, { flex: 1 }]}>{footer}</Text>
          </View>
        ) : null}
        {v.phase === 'sign' || v.phase === 'send_again' ? (
          <Button label="Open agreement" onPress={() => router.replace('/joining/agreement')} />
        ) : null}
      </ScrollView>
      {camera ? (
        <JoiningCamera
          mode="card" visible label={camera.label} onClose={() => setCamera(null)}
          onShot={(src) => { const k = camera.kind; setCamera(null); void send(k, src); }}
        />
      ) : null}
    </View>
  );
}

function Slot({ slot, sending, preview, primary, onCamera, onGallery }: {
  slot: SlotView; sending: Sending | null; preview: string | null; primary: boolean; onCamera: () => void; onGallery: () => void;
}) {
  const uri = sending?.localUri ?? preview;
  const working = sending && sending.phase !== 'failed';
  const failed = sending?.phase === 'failed';
  const status = working
    ? { text: sending.note ?? (sending.phase === 'preparing' ? 'Preparing…' : 'Sending…'), tone: sending.note ? tones.needs.fg : colors.text2 }
    : failed ? { text: sending.note, tone: tones.late.fg }
    : null;
  const again = slot.state === 'send_again' && !working;
  return (
    <Card style={again || failed ? { borderColor: failed ? tones.late.border : tones.needs.border } : undefined}>
      <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
        <View style={{ width: 96, height: 61, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: colors.field, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>
          {uri ? <Image source={{ uri }} style={{ width: 96, height: 61 }} resizeMode="cover" accessibilityLabel={`Photo of your ${slot.label}`} /> : <Icon name="camera" size={24} color={colors.text3} />}
        </View>
        <View style={{ flex: 1, gap: space.xs }}>
          <Text style={typo.cardTitle}>{slot.label}</Text>
          {status ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              {working ? <ActivityIndicator size="small" color={colors.action} /> : null}
              <Text style={[typo.secondary, { flex: 1, color: status.tone }]} accessibilityLiveRegion="polite">{status.text}</Text>
            </View>
          ) : slot.state === 'empty' ? (
            <Text style={typo.meta}>Not sent yet</Text>
          ) : slot.state === 'send_again' ? null : (
            <Chip label={slot.statusText} tone={slot.tone === 'done' ? 'done' : 'info'} icon={slot.state === 'accepted' ? 'check' : undefined} style={{ alignSelf: 'flex-start' }} />
          )}
        </View>
      </View>
      {again ? (
        <View style={{ marginTop: space.md, padding: space.md, borderRadius: radius.sm, backgroundColor: tones.needs.bg }} accessibilityRole="alert">
          <Text style={[typo.bodyStrong, { color: tones.needs.fg }]}>{`Send again: ${slot.reason ?? ''}`}</Text>
        </View>
      ) : null}
      {slot.canSend && !working ? (
        <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.md }}>
          <Button label="Take photo" icon="camera" variant={primary ? 'primary' : 'secondary'} flex onPress={onCamera} accessibilityLabel={`Take photo of your ${slot.label}`} />
          <Button label="From gallery" variant="quiet" onPress={onGallery} accessibilityLabel={`Choose your ${slot.label} from the gallery`} />
        </View>
      ) : null}
    </Card>
  );
}
