// Record control (field): the operator records audio or video for a case. A foreground service keeps the recording
// going when the app is in the background or the screen is locked, and each finished clip is queued on the outbox and
// starts uploading while recording continues — so long recordings reach the office in pieces, nothing is lost if the
// app is killed, and the operator can lock the phone.
//
// Recording is never hidden: Android shows an ongoing notification and the status-bar mic / camera dots the whole
// time (an OS anti-stalkerware guard we do not try to bypass), so the operator — and anyone being recorded — can see
// the phone is recording. The operator starts and stops it themselves; clips are saved into the app (evidence), not
// the gallery.
import { useCameraPermissions } from 'expo-camera';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Animated, PermissionsAndroid, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useCaptureContext } from '../src/capture/useCaptureContext';
import { NO_TASK_TEXT } from '../src/capture/item';
import {
  clipsLine, estimateClipMb, formatElapsed, RECORDER_TEXT, type RecordMode,
} from '../src/recorder/session';
import { useRecorder } from '../src/recorder/useRecorder';
import { colors, radius, s, size, space, tones, typo } from '../src/theme';
import { Banner } from '../src/ui/components';
import { EmptyState } from '../src/ui/EmptyState';
import { Icon } from '../src/ui/Icon';
import { IconButton } from '../src/ui/kit';
import { useOffline } from '../src/ui/OutboxProvider';
import { haptic, PressableScale, useReducedMotion } from '../src/ui/ux';

export default function Record() {
  const { caseId, taskId } = useLocalSearchParams<{ caseId: string; taskId?: string }>();
  const router = useRouter();
  const { snapshot: offline, guardCapture } = useOffline();
  const { controller, snapshot, available } = useRecorder();
  const { ctx } = useCaptureContext(caseId ?? '', taskId ?? null);
  const [perm, requestPerm] = useCameraPermissions();
  const reduced = useReducedMotion();

  const [mode, setMode] = useState<RecordMode>('audio');
  const [categoryCode, setCategoryCode] = useState<string | null>(null);
  const [permNote, setPermNote] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const recording = snapshot.recording;
  const openTaskId = ctx?.taskId ?? null;
  const chips = ctx?.chips ?? [];
  const elapsed = recording && snapshot.startedAtMs != null ? formatElapsed(now - snapshot.startedAtMs) : '00:00';

  // tick the clock once a second while recording, so the elapsed label advances
  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [recording]);

  // pulsing record dot (still when reduce-motion is on)
  const [pulse] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!recording || reduced) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.3, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [recording, reduced, pulse]);

  async function ensureAudio(): Promise<boolean> {
    try {
      const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      return res === PermissionsAndroid.RESULTS.GRANTED;
    } catch {
      return false;
    }
  }

  async function ensureCamera(): Promise<boolean> {
    if (perm?.granted) return true;
    const res = await requestPerm().catch(() => null);
    return res?.granted ?? false;
  }

  async function ensureNotifications(): Promise<void> {
    // Android 13+: the ongoing recording notification needs POST_NOTIFICATIONS. The service runs either way; this only
    // makes the notification visible. Best effort — never blocks recording.
    if (Platform.OS === 'android' && typeof Platform.Version === 'number' && Platform.Version >= 33) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => undefined);
    }
  }

  async function start() {
    if (!controller || !openTaskId || starting || recording) return;
    if (!guardCapture()) return;
    setStarting(true);
    setPermNote(null);
    try {
      if (!(await ensureAudio())) {
        setPermNote(RECORDER_TEXT.cannotStart);
        return;
      }
      if (mode === 'video' && !(await ensureCamera())) {
        setPermNote(RECORDER_TEXT.cannotStart);
        return;
      }
      await ensureNotifications();
      await controller.start(mode, { caseId: caseId!, taskId: openTaskId, categoryCode, checklistItemId: null });
      haptic.success();
    } catch {
      // controller set snapshot.problem; nothing more to do
    } finally {
      setStarting(false);
    }
  }

  async function stop() {
    if (!controller) return;
    await controller.stop();
    haptic.selection();
  }

  function leave() {
    if (recording) {
      Alert.alert('Still recording', 'Stop the recording before leaving. The clips are safe on the phone and keep uploading.', [{ text: 'OK' }]);
      return;
    }
    router.back();
  }

  const header = (
    <View style={{ minHeight: size.header, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.xs, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <IconButton name="back" accessibilityLabel="Back" onPress={leave} />
      <Text style={[typo.cardTitle, { flex: 1 }]}>Record</Text>
    </View>
  );

  if (!available) {
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        {header}
        <EmptyState
          icon="alert" title="Recording needs the latest app"
          body="This phone's app does not have the recording feature yet. Ask the office for an update."
          actionLabel="Back" actionVariant="primary" onAction={() => router.back()}
        />
      </SafeAreaView>
    );
  }

  const noTask = !openTaskId;

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false }} />
      {header}
      <ScrollView contentContainerStyle={{ padding: space.md, gap: space.md }}>
        {snapshot.problem ? <Banner kind="warning" text={snapshot.problem} /> : null}
        {permNote && !snapshot.problem ? <Banner kind="warning" text={permNote} /> : null}
        {noTask ? <Text style={[s.muted, { paddingVertical: space.sm }]}>{NO_TASK_TEXT}</Text> : null}

        {/* mode */}
        <View accessibilityRole="radiogroup" accessibilityLabel="What to record">
          <Text style={[typo.secondary, { marginBottom: space.xs }]}>What to record</Text>
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            {(['audio', 'video'] as const).map((m) => {
              const on = mode === m;
              return (
                <PressableScale
                  key={m} haptic="selection" scaleTo={0.97}
                  onPress={() => !recording && setMode(m)}
                  disabled={recording}
                  accessibilityRole="radio" accessibilityState={{ selected: on, disabled: recording }}
                  accessibilityLabel={m === 'audio' ? 'Audio only' : 'Video and audio'}
                  style={{
                    flex: 1, minHeight: 64, borderRadius: radius.card, borderWidth: 1, alignItems: 'center', justifyContent: 'center',
                    borderColor: on ? colors.action : colors.border, backgroundColor: on ? colors.actionTint : colors.card, opacity: recording ? 0.5 : 1,
                  }}
                >
                  <Text style={[s.text, { fontWeight: '700', color: on ? colors.action : colors.text }]}>{m === 'audio' ? 'Audio' : 'Video'}</Text>
                  <Text style={[s.muted, { fontSize: 13 }]}>{m === 'audio' ? 'Microphone' : 'Camera + mic'}</Text>
                </PressableScale>
              );
            })}
          </View>
          <Text style={[s.muted, { fontSize: 13, marginTop: space.xs }]}>
            Saved in ~1-minute clips (about {estimateClipMb(mode, 60_000)} MB each) that upload as they finish.
          </Text>
        </View>

        {/* category (optional) */}
        {chips.length > 0 && !recording ? (
          <View>
            <Text style={[typo.secondary, { marginBottom: space.xs }]}>Category (optional)</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              {chips.map((c) => {
                const on = categoryCode === c.code;
                return (
                  <PressableScale
                    key={c.code} haptic="selection" scaleTo={0.96} hitSlop={6}
                    onPress={() => setCategoryCode(on ? null : c.code)}
                    accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`Category ${c.name}`}
                    style={{
                      minHeight: 36, paddingHorizontal: space.md, borderRadius: radius.chip, flexDirection: 'row', alignItems: 'center', gap: space.xs,
                      borderWidth: 1, borderColor: on ? colors.action : colors.border, backgroundColor: on ? colors.actionTint : colors.card,
                    }}
                  >
                    {on ? <Icon name="check" size={16} color={colors.action} /> : null}
                    <Text style={[typo.secondary, { color: on ? colors.action : colors.text }]}>{c.name}</Text>
                  </PressableScale>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* recording card */}
        {recording ? (
          <View style={{ borderRadius: radius.card, borderWidth: 1, borderColor: tones.late.border, backgroundColor: colors.card, padding: space.md, gap: space.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }} accessibilityLiveRegion="polite">
              <Animated.View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: tones.late.fg, opacity: pulse }} />
              <Text style={[s.text, { fontWeight: '700' }]}>Recording {snapshot.mode === 'video' ? 'video' : 'audio'}</Text>
              <Text style={[s.text, { marginLeft: 'auto', fontVariant: ['tabular-nums'], fontWeight: '700' }]}>{elapsed}</Text>
            </View>
            <Text style={s.muted}>{clipsLine(snapshot.queued, true)}{offline.online ? '' : ' · will send when online'}</Text>
          </View>
        ) : snapshot.queued > 0 ? (
          <Text style={s.muted}>{clipsLine(snapshot.queued, false)}{offline.online ? '' : ' · will send when online'}</Text>
        ) : null}

        {/* the honesty note */}
        <Text style={[s.muted, { fontSize: 13 }]}>
          Recording keeps going when the screen is off or you use other apps. A notification and the
          microphone/camera light stay on the whole time, so it is clear the phone is recording.
        </Text>

        {/* start / stop */}
        {recording ? (
          <PressableScale
            onPress={() => void stop()} scaleTo={0.97} accessibilityRole="button" accessibilityLabel="Stop recording"
            style={{ minHeight: 60, borderRadius: radius.button, backgroundColor: tones.late.fg, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ color: colors.onAction, fontSize: 18, fontWeight: '700' }}>Stop recording</Text>
          </PressableScale>
        ) : (
          <PressableScale
            onPress={() => void start()} disabled={noTask || starting} scaleTo={0.97}
            accessibilityRole="button" accessibilityLabel={mode === 'video' ? 'Start recording video' : 'Start recording audio'}
            accessibilityState={{ disabled: noTask || starting, busy: starting }}
            style={{ minHeight: 60, borderRadius: radius.button, backgroundColor: colors.action, alignItems: 'center', justifyContent: 'center', opacity: noTask || starting ? 0.4 : 1 }}
          >
            {starting ? <ActivityIndicator color={colors.onAction} /> : <Text style={{ color: colors.onAction, fontSize: 18, fontWeight: '700' }}>Start recording</Text>}
          </PressableScale>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
