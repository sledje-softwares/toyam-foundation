// D85 camera for the joining documents: the app's camera (expo-camera, same access screen as app/camera.tsx) in two
// modes, opened as a full-screen modal over the cards / agreement screen. Nothing goes into the case outbox.
//   card   one card (Aadhaar front / back, PAN) inside a card-shaped frame; the shot is shown with Use photo / Retake.
//   pages  the printed, signed agreement page by page: "Page k of N" above the shutter, a strip of numbered thumbnails
//          in page order (tap one to retake it), Send when N are taken (fewer after a confirm). Each page is
//          prepared while the FE goes on (JPEG ≤ 2048 px, hash, footer OCR). Logic in src/joining/pages.ts (tested).
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Linking, Modal, ScrollView, Text, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { checkPagePhoto, PAGE_PASSES, pageBudgetBytes } from '../../joining/files';
import type { PreparedPhoto } from '../../joining/flow';
import { deleteOwn, preparePhoto, PrepareError, readFooter } from '../../joining/native';
import {
  canShoot, dropLast, retake, sendCheck, sendLabel, settle, shoot, shutterLabel, startPages, type PageMode,
} from '../../joining/pages';
import { colors, size, space } from '../../theme';
import { cameraGate, cameraGateText, shouldAutoAskCamera } from '../../ui-logic/cameraAccess';
import { EmptyState } from '../EmptyState';
import { Icon } from '../Icon';
import { haptic, PressableScale, useConfirm } from '../ux';

export interface ShotSource {
  uri: string;
  width: number;
  height: number;
}

export interface PreparedPage {
  photo: PreparedPhoto;
  codeRead: string | null;
}

type Props =
  | { mode: 'card'; visible: boolean; label: string; onClose: () => void; onShot: (s: ShotSource) => void }
  | { mode: 'pages'; visible: boolean; total: number; onClose: () => void; onSend: (pages: PreparedPage[]) => void };

const ACCESS_BODY = 'To photograph your cards and your signed agreement.';

/** Android Back inside the modal arrives as Modal.onRequestClose (BackHandler does not fire there): the open camera's handler. */
const backSlot: { current: (() => void) | null } = { current: null };

export function JoiningCamera(props: Props) {
  return (
    <Modal visible={props.visible} animationType="slide" statusBarTranslucent onRequestClose={() => backSlot.current?.()}>
      {props.visible ? (props.mode === 'card' ? <CardCamera {...props} /> : <PagesCamera {...props} />) : null}
    </Modal>
  );
}

// ------------------------------------------------------------------ shared pieces

function useCameraGate() {
  const [perm, requestPerm, getPerm] = useCameraPermissions();
  const gate = cameraGate(perm);
  const asked = useRef(false);
  useEffect(() => {
    if (!shouldAutoAskCamera(gate, asked.current)) return;
    asked.current = true;
    requestPerm().catch(() => undefined);
  }, [gate, requestPerm]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') getPerm().catch(() => undefined); });
    return () => sub.remove();
  }, [getPerm]);
  return { gate, requestPerm };
}

function AccessScreen({ gate, onAsk, onClose }: { gate: ReturnType<typeof cameraGate>; onAsk: () => void; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const t = cameraGateText(gate);
  if (!t) return <View style={{ flex: 1, backgroundColor: '#000' }} />;
  return (
    <View style={{ flex: 1, backgroundColor: colors.screen, paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <EmptyState
        icon="camera" title={t.title} body={ACCESS_BODY} actionLabel={t.actionLabel} actionVariant="primary"
        onAction={t.action === 'ask' ? onAsk : () => { Linking.openSettings().catch(() => undefined); }}
        secondaryLabel={t.dismissLabel} onSecondary={onClose}
      />
    </View>
  );
}

const ctl = { minHeight: 56, minWidth: 64, paddingHorizontal: 12, borderRadius: 12, alignItems: 'center' as const, justifyContent: 'center' as const };
const ctlText = { color: '#fff', fontSize: 16, fontWeight: '700' as const };

function Shutter({ onPress, label, disabled }: { onPress: () => void; label: string; disabled?: boolean }) {
  return (
    <PressableScale
      onPress={onPress} disabled={disabled} scaleTo={0.9} ripple={false} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={{ width: 76, height: 76, borderRadius: 38, borderWidth: 5, borderColor: '#fff', backgroundColor: colors.action, opacity: disabled ? 0.35 : 1 }}
    />
  );
}

// ------------------------------------------------------------------ card mode

function CardCamera({ label, onClose, onShot }: { label: string; onClose: () => void; onShot: (s: ShotSource) => void }) {
  const insets = useSafeAreaInsets();
  const { gate, requestPerm } = useCameraGate();
  const cam = useRef<CameraView>(null);
  const [shot, setShot] = useState<ShotSource | null>(null);
  const [busy, setBusy] = useState(false);
  const [torch, setTorch] = useState(false);

  async function take() {
    if (!cam.current || busy) return;
    haptic.light();
    setBusy(true);
    try {
      const pic = await cam.current.takePictureAsync({ quality: 0.95, shutterSound: false });
      if (pic) setShot({ uri: pic.uri, width: pic.width, height: pic.height });
    } catch {
      // nothing taken; the FE presses again
    } finally {
      setBusy(false);
    }
  }

  function retakeShot() {
    if (shot) deleteOwn(shot.uri);
    setShot(null);
  }

  function close() {
    if (shot) deleteOwn(shot.uri);
    onClose();
  }

  // Android Back: from the preview back to the camera, else close
  useBack(shot ? retakeShot : close);

  if (gate !== 'preview') return gate === 'loading' ? <View style={{ flex: 1, backgroundColor: '#000' }} /> : <AccessScreen gate={gate} onAsk={() => { requestPerm().catch(() => undefined); }} onClose={close} />;

  return (
    <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <View style={{ flex: 1 }}>
        {shot ? (
          <Image source={{ uri: shot.uri }} style={{ flex: 1 }} resizeMode="contain" accessibilityLabel={`Photo of your ${label}`} />
        ) : (
          <>
            <CameraView ref={cam} style={{ flex: 1 }} facing="back" enableTorch={torch} animateShutter={false} />
            {/* card frame: ID-1 card shape (85.6 × 54 mm) in the middle of the preview */}
            <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ width: '86%', aspectRatio: 1.586, borderWidth: 3, borderColor: '#fff', borderRadius: 14 }} />
            </View>
          </>
        )}
      </View>
      <View style={{ backgroundColor: '#000', paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.lg, gap: space.md }}>
        <Text accessibilityLiveRegion="polite" style={{ color: '#fff', fontSize: 17, lineHeight: 22, fontWeight: '700', textAlign: 'center' }}>
          {shot ? `Can you read every line of your ${label}?` : `Fit your ${label} inside the frame`}
        </Text>
        {shot ? (
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <PressableScale onPress={retakeShot} accessibilityRole="button" style={[ctl, { flex: 1, borderWidth: 1.5, borderColor: '#fff' }]}>
              <Text style={ctlText}>Retake</Text>
            </PressableScale>
            <PressableScale onPress={() => { const s = shot; setShot(null); onShot(s); }} haptic="success" accessibilityRole="button" style={[ctl, { flex: 1, backgroundColor: colors.action }]}>
              <Text style={ctlText}>Use photo</Text>
            </PressableScale>
          </View>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <PressableScale onPress={close} accessibilityRole="button" accessibilityLabel="Close camera" style={ctl}>
              <Icon name="cross" color="#fff" />
            </PressableScale>
            <Shutter onPress={() => void take()} label={`Take photo of your ${label}`} disabled={busy} />
            <PressableScale onPress={() => setTorch((t) => !t)} haptic="selection" accessibilityRole="switch" accessibilityState={{ checked: torch }} accessibilityLabel="Torch" style={ctl}>
              <Text style={[ctlText, torch && { color: '#FEC84B' }]}>{torch ? 'Torch on' : 'Torch'}</Text>
            </PressableScale>
          </View>
        )}
      </View>
    </View>
  );
}

// ------------------------------------------------------------------ pages mode

function PagesCamera({ total, onClose, onSend }: { total: number; onClose: () => void; onSend: (pages: PreparedPage[]) => void }) {
  const insets = useSafeAreaInsets();
  const confirm = useConfirm();
  const { gate, requestPerm } = useCameraGate();
  const cam = useRef<CameraView>(null);
  const strip = useRef<ScrollViewInstance>(null);
  const [mode, setModeState] = useState<PageMode<PreparedPage>>(() => startPages<PreparedPage>(total));
  // async shots read and write the newest state synchronously (a page may finish saving while the next is taken)
  const modeRef = useRef(mode);
  const setMode = (m: PageMode<PreparedPage>) => {
    modeRef.current = m;
    setModeState(m);
  };
  const [torch, setTorch] = useState(false);
  const [taking, setTaking] = useState(false);
  const closed = useRef(false);
  const budget = pageBudgetBytes(total);

  // closing without Send deletes every prepared page (and results that arrive later)
  useEffect(() => () => {
    closed.current = true;
  }, []);

  const dropEntry = (e: { status: string; file?: PreparedPage } | null) => {
    if (e && e.status === 'ready' && e.file) deleteOwn(e.file.photo.uri);
  };

  async function take() {
    if (!cam.current || taking || !canShoot(modeRef.current)) return;
    haptic.light();
    setTaking(true);
    const key = `${Date.now()}-${Math.random()}`;
    let pic;
    try {
      pic = await cam.current.takePictureAsync({ quality: 0.92, shutterSound: false });
    } catch {
      pic = null;
    } finally {
      setTaking(false);
    }
    if (!pic) return;
    const r = shoot(modeRef.current, key);
    dropEntry(r.replaced as { status: string; file?: PreparedPage } | null);
    setMode(r.mode);
    setTimeout(() => strip.current?.scrollToEnd({ animated: true }), 50);
    let result: { file: PreparedPage } | { message: string };
    try {
      const photo = await preparePhoto({ uri: pic.uri, width: pic.width, height: pic.height }, PAGE_PASSES, budget, 'pages');
      const g = checkPagePhoto(photo.mime, photo.size);
      if (!g.ok) {
        deleteOwn(photo.uri);
        result = { message: g.message };
      } else {
        result = { file: { photo, codeRead: await readFooter(photo.uri) } };
      }
    } catch (e) {
      result = { message: e instanceof PrepareError ? e.message : 'This page could not be saved.' };
    }
    if (closed.current) {
      if ('file' in result) deleteOwn(result.file.photo.uri);
      return;
    }
    const s = settle(modeRef.current, key, result);
    if (!s.kept && 'file' in result) deleteOwn(result.file.photo.uri); // retaken meanwhile
    setMode(s.mode);
  }

  async function close() {
    const n = modeRef.current.pages.length;
    if (n > 0 && !(await confirm({
      title: `Discard ${n} ${n === 1 ? 'page' : 'pages'}?`, body: 'They have not been sent.',
      confirmLabel: 'Discard', cancelLabel: 'Keep', tone: 'danger',
    }))) return;
    for (const p of modeRef.current.pages) dropEntry(p as { status: string; file?: PreparedPage });
    onClose();
  }

  async function removeLast() {
    const d = dropLast(modeRef.current);
    dropEntry(d.removed as { status: string; file?: PreparedPage } | null);
    setMode(d.mode);
  }

  async function send() {
    const c = sendCheck(modeRef.current);
    if (c.kind === 'none' || c.kind === 'wait') return;
    if (c.kind === 'retake') {
      await confirm({ title: `Retake page ${c.page}`, body: c.message, confirmLabel: 'OK', cancelLabel: 'Close' });
      setMode(retake(modeRef.current, c.page - 1));
      return;
    }
    if (c.kind === 'confirm' && !(await confirm({ title: c.title, body: c.body, confirmLabel: c.confirmLabel, cancelLabel: 'Take more', tone: 'warning' }))) return;
    onSend(c.files);
  }

  useBack(() => { void close(); });

  if (gate !== 'preview') return gate === 'loading' ? <View style={{ flex: 1, backgroundColor: '#000' }} /> : <AccessScreen gate={gate} onAsk={() => { requestPerm().catch(() => undefined); }} onClose={() => void close()} />;

  const check = sendCheck(mode);
  const sendable = check.kind === 'ready' || check.kind === 'confirm' || check.kind === 'retake';
  const saving = check.kind === 'wait';
  const allTaken = !canShoot(mode);

  return (
    <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <View style={{ flex: 1 }}>
        <CameraView ref={cam} style={{ flex: 1 }} facing="back" enableTorch={torch} animateShutter={false} />
        {/* A4 frame: the whole page, footer included, must be in the photo */}
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ height: '92%', aspectRatio: 1 / 1.414, borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)', borderRadius: 6 }} />
        </View>
      </View>
      {mode.pages.length > 0 ? (
        <ScrollView ref={strip} horizontal style={{ maxHeight: 96, backgroundColor: '#111' }} contentContainerStyle={{ padding: 8, gap: 8 }}>
          {mode.pages.map((p, i) => {
            const selected = mode.current === i;
            return (
              <PressableScale
                key={p.key} onPress={() => setMode(retake(modeRef.current, i))} scaleTo={0.94} accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={p.status === 'error' ? `Page ${i + 1} not saved, tap to retake` : selected ? `Page ${i + 1}, will be retaken` : `Page ${i + 1}, tap to retake`}
                style={{ width: 60, height: 80, borderRadius: 6, overflow: 'hidden', backgroundColor: '#333', alignItems: 'center', justifyContent: 'center', borderWidth: selected ? 3 : 0, borderColor: '#FEC84B' }}
              >
                {p.status === 'ready' ? <Image source={{ uri: p.file.photo.uri }} style={{ width: 60, height: 80 }} resizeMethod="resize" /> : null}
                {p.status === 'preparing' ? <ActivityIndicator color="#fff" /> : null}
                {p.status === 'error' ? <Text style={{ color: '#fff', fontSize: 24 }}>!</Text> : null}
                <View style={{ position: 'absolute', left: 0, bottom: 0, minWidth: 22, paddingHorizontal: 4, backgroundColor: '#000B', borderTopRightRadius: 6 }}>
                  <Text style={{ color: '#fff', fontSize: 13, fontWeight: '700', textAlign: 'center' }}>{i + 1}</Text>
                </View>
              </PressableScale>
            );
          })}
        </ScrollView>
      ) : null}
      <View style={{ backgroundColor: '#000', paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.lg, gap: space.md }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 24 }}>
          <Text accessibilityLiveRegion="polite" style={{ flex: 1, color: mode.current < mode.pages.length ? '#FEC84B' : '#fff', fontSize: 17, lineHeight: 22, fontWeight: '700' }}>
            {shutterLabel(mode)}
          </Text>
          {mode.pages.length > 0 && mode.current >= mode.pages.length ? (
            <PressableScale onPress={() => void removeLast()} accessibilityRole="button" accessibilityLabel={`Remove page ${mode.pages.length}`} style={{ minHeight: size.touch, justifyContent: 'center', paddingHorizontal: space.sm }}>
              <Text style={{ color: '#D0D5DD', fontSize: 15, fontWeight: '600' }}>Remove last</Text>
            </PressableScale>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <PressableScale onPress={() => void close()} accessibilityRole="button" accessibilityLabel={mode.pages.length > 0 ? 'Close without sending' : 'Close camera'} style={ctl}>
            <Icon name="cross" color="#fff" />
          </PressableScale>
          <PressableScale onPress={() => setTorch((t) => !t)} haptic="selection" accessibilityRole="switch" accessibilityState={{ checked: torch }} accessibilityLabel="Torch" style={ctl}>
            <Text style={[ctlText, torch && { color: '#FEC84B' }]}>{torch ? 'Torch on' : 'Torch'}</Text>
          </PressableScale>
          <Shutter onPress={() => void take()} label={shutterLabel(mode)} disabled={taking || allTaken} />
          <PressableScale
            onPress={() => void send()} disabled={!sendable} accessibilityRole="button"
            accessibilityLabel={saving ? 'Saving pages' : sendLabel(mode)} accessibilityState={{ disabled: !sendable, busy: saving }}
            style={[ctl, { minWidth: 96, backgroundColor: colors.action, opacity: sendable ? 1 : 0.4 }]}
          >
            <Text style={ctlText}>{saving ? 'Saving…' : sendLabel(mode)}</Text>
          </PressableScale>
        </View>
      </View>
    </View>
  );
}

/** Registers the open camera's Back handler (see backSlot). */
function useBack(handler: () => void) {
  const ref = useRef(handler);
  useEffect(() => { ref.current = handler; });
  useEffect(() => {
    backSlot.current = () => ref.current();
    return () => { backSlot.current = null; };
  }, []);
}
