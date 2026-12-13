// In-app camera (5.4): single shots and bursts, torch, GPS (camera only, optional), device capture time.
// Shots are compressed, copied into the app sandbox (never the gallery) and hashed while the operator
// keeps shooting; Done queues them with the composer's caption and category chip. Opened from a checklist row
// ("Shoot", case screen) the draft's category is that item's and the bottom bar names the item (`item` param).
// Without camera access the screen asks once per open (system prompt), then shows "Allow camera" or, when the
// permission is permanently denied, "Open settings"; it re-checks when the app comes back. Location is asked only
// after the preview is up (src/ui-logic/cameraAccess.ts) and never blocks a photo.
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Location from 'expo-location';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, AppState, BackHandler, Image, Linking, ScrollView, Text, View, type ScrollViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { drafts } from '../src/capture/draft';
import { fixForShot, fixFrom, isUsableFix, WAITING_FOR_FIX_TEXT, type Fix } from '../src/capture/fix';
import { createGeoTokenClient, GEO_REFRESH_MS } from '../src/capture/geoToken';
import { buildNewItems, type PreparedFile } from '../src/capture/item';
import { CaptureError, discardPrepared, prepareCameraShot } from '../src/capture/prepare';
import { colors, s, size, space } from '../src/theme';
import { cameraGate, cameraGateText, locationStep, shouldAutoAskCamera } from '../src/ui-logic/cameraAccess';
import { Banner } from '../src/ui/components';
import { EmptyState } from '../src/ui/EmptyState';
import { Icon } from '../src/ui/Icon';
import { IconButton } from '../src/ui/kit';
import { useOffline } from '../src/ui/OutboxProvider';
import { EnterItem, haptic, PressableScale, timing, useConfirm, useReducedMotion, useSnackbar } from '../src/ui/ux';

type Shot = { key: string; state: 'preparing' } | { key: string; state: 'ready'; file: PreparedFile } | { key: string; state: 'error'; message: string };

const NO_GPS_TEXT = 'Photos are sent without location. You can allow location for this app in the phone settings.';

export default function Camera() {
  const { caseId, taskId, item } = useLocalSearchParams<{ caseId: string; taskId: string; item?: string }>();
  const router = useRouter();
  const { outbox, storage, guardCapture, snapshot } = useOffline();
  const online = snapshot.online;
  const [perm, requestPerm, getPerm] = useCameraPermissions();
  const gate = cameraGate(perm);
  const askedCamera = useRef(false);
  const [previewReady, setPreviewReady] = useState(false);
  const cam = useRef<CameraView>(null);
  const [torch, setTorch] = useState(false);
  const [shots, setShots] = useState<Shot[]>([]);
  const [gpsNote, setGpsNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // D88: the newest fix with its own timestamp; used for a shot only while fresh and precise
  const fix = useRef<Fix | null>(null);
  const [fixOk, setFixOk] = useState(false);
  const [locationOn, setLocationOn] = useState(false);
  const [geo] = useState(() => createGeoTokenClient({
    baseUrl: process.env.EXPO_PUBLIC_WEB_URL,
    fetch: (url, init) => fetch(url, init),
    now: Date.now,
  }));
  const snackbar = useSnackbar();
  const confirm = useConfirm();
  const reduced = useReducedMotion();
  // brief white flash over the preview at the shutter (none with reduce motion; the shutter haptic still plays)
  const [flash] = useState(() => new Animated.Value(0));
  const shotsRow = useRef<ScrollViewInstance>(null);
  const prepared = useRef(new Map<string, PreparedFile>());
  const sent = useRef(false);
  const closed = useRef(false);

  // Camera: the system prompt once per open (opening the camera is the request); "Only this time" grants simply ask
  // again on the next open. Re-read when the app comes back (from the phone settings or a system prompt).
  useEffect(() => {
    if (!shouldAutoAskCamera(gate, askedCamera.current)) return;
    askedCamera.current = true;
    requestPerm().catch(() => undefined);
  }, [gate, requestPerm]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') getPerm().catch(() => undefined); });
    return () => sub.remove();
  }, [getPerm]);

  // GPS: asked once per open and only after the preview is up (never stacked on the camera prompt); refusal is
  // fine, photos go without location.
  useEffect(() => {
    if (!previewReady) return;
    let sub: Location.LocationSubscription | null = null;
    let live = true;
    void (async () => {
      let step;
      try {
        let p = await Location.getForegroundPermissionsAsync();
        step = locationStep({ previewReady, perm: p, askedThisOpen: false });
        if (step === 'ask') {
          p = await Location.requestForegroundPermissionsAsync();
          step = locationStep({ previewReady, perm: p, askedThisOpen: true });
        }
      } catch {
        step = 'none';
      }
      if (!live) return;
      if (step !== 'use') {
        setGpsNote(NO_GPS_TEXT);
        return;
      }
      try {
        setLocationOn(true);
        const last = await Location.getLastKnownPositionAsync();
        // a stale last-known fix is dropped by isUsableFix; it only primes the watch
        if (last) fix.current = fixFrom(last);
        setFixOk(isUsableFix(fix.current, Date.now()));
        // time-based updates (not only on movement) so a fix does not age out while the operator stands still
        sub = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, distanceInterval: 0, timeInterval: 5000 }, (pos) => {
          fix.current = fixFrom(pos);
          setFixOk(isUsableFix(fix.current, Date.now()));
        });
        if (!live) sub.remove();
      } catch {
        setGpsNote('Location is not available right now. Photos are sent without it.');
      }
    })();
    return () => {
      live = false;
      sub?.remove();
    };
  }, [previewReady]);

  // D88: re-check the fix's age every 5 s so the note comes back when it goes stale
  useEffect(() => {
    if (!locationOn) return;
    const t = setInterval(() => setFixOk(isUsableFix(fix.current, Date.now())), 5000);
    return () => clearInterval(t);
  }, [locationOn]);

  // D88: network token while the camera is open and online (on open, then every 2 min); failures are silent
  useEffect(() => {
    if (!online) return;
    void geo.refresh();
    const t = setInterval(() => { void geo.refresh(); }, GEO_REFRESH_MS);
    return () => clearInterval(t);
  }, [online, geo]);

  // Leaving without Send: remove the unsent shots from the sandbox.
  useEffect(() => {
    const files = prepared.current;
    return () => {
      closed.current = true;
      if (sent.current) return;
      for (const f of files.values()) void discardPrepared(f);
    };
  }, []);

  async function shoot() {
    if (!cam.current || !guardCapture()) return;
    haptic.light();
    if (!reduced) {
      flash.setValue(0.7);
      timing(flash, 0, 'slow', { reduced }).start();
    }
    const key = `${Date.now()}-${Math.random()}`;
    const capturedAt = new Date().toISOString(); // device clock at the shutter
    // D88: only a fresh, precise fix goes on the shot; the mock flag and the network token ride along silently
    const { gps: at, mocked } = fixForShot(fix.current, Date.now());
    const geoToken = geo.current();
    let pic;
    try {
      pic = await cam.current.takePictureAsync({ quality: 0.92, exif: true, shutterSound: false });
    } catch {
      return;
    }
    if (!pic) return;
    setShots((x) => [...x, { key, state: 'preparing' }]);
    setTimeout(() => shotsRow.current?.scrollToEnd({ animated: !reduced }), 50);
    try {
      const file = await prepareCameraShot({ uri: pic.uri, width: pic.width, height: pic.height, exif: pic.exif ?? null, capturedAt, gps: at, locationMocked: mocked, geoToken });
      if (closed.current) {
        void discardPrepared(file); // screen closed while this shot was being saved
        return;
      }
      prepared.current.set(key, file);
      setShots((x) => x.map((sh) => (sh.key === key ? { key, state: 'ready', file } : sh)));
    } catch (e) {
      const message = e instanceof CaptureError ? e.message : 'This photo could not be saved. Please take it again.';
      setShots((x) => x.map((sh) => (sh.key === key ? { key, state: 'error', message } : sh)));
    }
  }

  function drop(key: string) {
    const f = prepared.current.get(key);
    prepared.current.delete(key);
    if (f) void discardPrepared(f);
    setShots((x) => x.filter((sh) => sh.key !== key));
  }

  async function askDrop(sh: Shot) {
    const ok = await confirm(sh.state === 'error'
      ? { title: 'Photo not saved', body: sh.message, confirmLabel: 'Remove', cancelLabel: 'Keep', tone: 'danger' }
      : { title: 'Remove this photo?', body: 'It has not been sent and will be deleted from this phone.', confirmLabel: 'Remove', cancelLabel: 'Keep', tone: 'danger' });
    if (ok) drop(sh.key);
  }

  /** Close: with photos not queued yet, ask first (they would be deleted). */
  async function close() {
    const n = shots.filter((sh) => sh.state !== 'error').length;
    if (n > 0 && !(await confirm({
      title: `Discard ${n} ${n === 1 ? 'photo' : 'photos'}?`, body: 'They have not been queued. Tap Done to send them instead.',
      confirmLabel: 'Discard', cancelLabel: 'Keep', tone: 'danger',
    }))) return;
    router.back();
  }

  // Android Back with photos not queued yet asks like Close does
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; });
  const hasShots = shots.some((sh) => sh.state !== 'error');
  useEffect(() => {
    if (!hasShots) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { void closeRef.current(); return true; });
    return () => sub.remove();
  }, [hasShots]);

  const ready = shots.flatMap((sh) => (sh.state === 'ready' ? [sh.file] : []));
  const waiting = shots.some((sh) => sh.state === 'preparing');

  async function send() {
    if (!outbox || !caseId) return;
    const d = drafts.get(caseId);
    const built = buildNewItems({ caseId, taskId: taskId ?? null, text: d.text, categoryCode: d.categoryCode, files: ready });
    if (!built.ok) {
      Alert.alert('Not sent', built.message);
      return;
    }
    setBusy(true);
    try {
      for (const item of built.items) {
        await outbox.enqueue(item);
        for (const f of item.files) for (const [k, v] of prepared.current) if (v === f) prepared.current.delete(k);
      }
      sent.current = true;
      drafts.sent(caseId, true); // caption used; picked files stay in the composer
      const n = ready.length;
      router.back();
      // shown on the thread (the snackbar lives above the screens); success haptic comes with it
      snackbar.show({
        message: `${n} ${n === 1 ? 'photo' : 'photos'} queued${online ? '' : ' · will send when online'}`,
        kind: 'success',
      });
    } catch {
      haptic.error();
      Alert.alert('Not saved', 'The photos could not be saved on this phone. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (gate === 'loading') return <View style={[s.screen, { backgroundColor: '#000' }]} />;
  const gateText = cameraGateText(gate);
  if (gateText) {
    // One question: why can't I take photos and how do I fix it? One action: ask again / open the phone settings.
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        <View style={{ minHeight: size.header, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.xs }}>
          <IconButton name="cross" accessibilityLabel="Close camera" onPress={() => void close()} />
        </View>
        <EmptyState
          icon="camera" title={gateText.title} body={gateText.body}
          actionLabel={gateText.actionLabel} actionVariant="primary"
          onAction={gateText.action === 'ask'
            ? () => { requestPerm().catch(() => undefined); }
            : () => { Linking.openSettings().catch(() => undefined); }}
          secondaryLabel={gateText.dismissLabel} onSecondary={() => void close()}
          style={{ paddingBottom: size.header + space.xxxl }}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#000' }} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false }} />
      {storage.banner ? <Banner kind="warning" text={storage.banner} /> : null}
      <View style={{ flex: 1 }}>
        <CameraView ref={cam} style={{ flex: 1 }} facing="back" enableTorch={torch} animateShutter={false} onCameraReady={() => setPreviewReady(true)} />
        <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#fff', opacity: flash }} />
      </View>
      {!gpsNote && locationOn && !fixOk ? <Text style={{ color: '#fff', fontSize: 15, padding: 8, backgroundColor: '#0008' }}>{WAITING_FOR_FIX_TEXT}</Text> : null}
      {gpsNote ? <Text style={{ color: '#fff', fontSize: 15, padding: 8, backgroundColor: '#0008' }}>{gpsNote}</Text> : null}
      {shots.length > 0 ? (
        <ScrollView ref={shotsRow} horizontal style={{ maxHeight: 84, backgroundColor: '#111' }} contentContainerStyle={{ padding: 8, gap: 8 }}>
          {shots.map((sh, i) => (
            <EnterItem key={sh.key} animate>
              <PressableScale
                onPress={() => void askDrop(sh)} scaleTo={0.92}
                accessibilityRole="button"
                accessibilityLabel={sh.state === 'error' ? `Photo ${i + 1} not saved, tap to remove` : sh.state === 'preparing' ? `Photo ${i + 1}, saving` : `Photo ${i + 1}, tap to remove`}
                style={{ width: 68, height: 68, borderRadius: 6, overflow: 'hidden', backgroundColor: '#333', alignItems: 'center', justifyContent: 'center' }}
              >
                {sh.state === 'ready' ? <Image source={{ uri: sh.file.local_path }} style={{ width: 68, height: 68 }} resizeMethod="resize" /> : null}
                {sh.state === 'preparing' ? <ActivityIndicator color="#fff" /> : null}
                {sh.state === 'error' ? <Text style={{ color: '#fff', fontSize: 24 }}>!</Text> : null}
              </PressableScale>
            </EnterItem>
          ))}
        </ScrollView>
      ) : null}
      <View style={{ backgroundColor: '#000', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16 }}>
        {/* what is being shot and how many: one line, read by screen readers when it changes */}
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, minHeight: 24, marginBottom: 12 }}>
          {item ? <Text style={{ flex: 1, color: '#fff', fontSize: 17, lineHeight: 22, fontWeight: '700' }} numberOfLines={2}>{item}</Text> : <View style={{ flex: 1 }} />}
          <Text style={{ color: '#D0D5DD', fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
            {shots.length === 0 ? 'No photos yet' : `${shots.length} ${shots.length === 1 ? 'photo' : 'photos'}${waiting ? ' · saving…' : ''}`}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <PressableScale onPress={() => void close()} accessibilityRole="button" accessibilityLabel={ready.length > 0 ? 'Close without sending' : 'Close camera'} style={ctl}>
            <Icon name="cross" color="#fff" />
          </PressableScale>
          <PressableScale onPress={() => setTorch((t) => !t)} haptic="selection" accessibilityRole="switch" accessibilityState={{ checked: torch }} accessibilityLabel="Torch" style={ctl}>
            <Text style={[ctlText, torch && { color: '#FEC84B' }]}>{torch ? 'Torch on' : 'Torch'}</Text>
          </PressableScale>
          <PressableScale onPress={() => void shoot()} scaleTo={0.9} ripple={false} accessibilityRole="button" accessibilityLabel={item ? `Take photo of ${item}` : 'Take photo'}
            style={{ width: 76, height: 76, borderRadius: 38, borderWidth: 5, borderColor: '#fff', backgroundColor: colors.action }} />
          <PressableScale onPress={() => void send()} disabled={ready.length === 0 || waiting || busy} accessibilityRole="button"
            accessibilityLabel={waiting ? 'Saving photos' : `Done, queue ${ready.length} ${ready.length === 1 ? 'photo' : 'photos'}`}
            accessibilityState={{ disabled: ready.length === 0 || waiting || busy, busy: waiting || busy }}
            style={[ctl, { minWidth: 88, backgroundColor: colors.action, opacity: ready.length === 0 || waiting || busy ? 0.4 : 1 }]}>
            <Text style={ctlText}>{waiting ? 'Saving…' : ready.length > 0 ? `Done (${ready.length})` : 'Done'}</Text>
          </PressableScale>
        </View>
      </View>
    </SafeAreaView>
  );
}

const ctl = { minHeight: 56, minWidth: 64, paddingHorizontal: 10, borderRadius: 12, alignItems: 'center' as const, justifyContent: 'center' as const };
const ctlText = { color: '#fff', fontSize: 16, fontWeight: '700' as const };
