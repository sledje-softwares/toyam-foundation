// Crop a recording (D86, docs/23 §2). Opened from the operator's own recording bubble ("Crop" / "Change crops").
//
// Design (ui-design-method): the operator is outdoors, often right after an interview, on a Galaxy F12-class phone,
// one hand. The one question: "which parts of this recording do I keep?". The one action: Save, at the bottom (thumb).
//   - Player card: position "2:13 / 7:45" (the strong element), the timeline (tap to move; crops in blue, the mark
//     being made in amber, playhead), −10 s / play-pause (64 dp) / +10 s, then two big buttons Start here / End here.
//     Marking works while playing or paused: Start here at the playhead, play on, End here.
//   - Crops list: one row per crop in time order with its length; tap a row to edit it (name, ±1 s on each edge,
//     checklist item, play just this crop, remove). One row open at a time.
//   - Footer: what saving means (each crop becomes its own file; the rest is erased 2 days after saving), the first
//     problem if the list cannot be saved, and Save N crops.
// Drag handles were left out on purpose: on a 360 dp timeline a thumb cannot place an edge to the second; ±1 s
// buttons and Start / End at the playhead can. A video recording shows its picture above the timeline (live while
// playing, the exact frame at the playhead whenever stopped, so a tap on the timeline or Start here shows where it
// is), and an open crop shows its first and last frame beside Start / End, updated with every ±1 s.
// States: recording unknown on this phone, crops final, task no longer open, parts not all known (Save waits),
// no player in this build (marking still works by tapping the timeline), playback needing a connection.
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BackHandler, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import type { ThreadFiles } from '../src/cache/caseCache';
import type { ChecklistRow } from '../src/ui-logic/offline';
import type { TaskDetails } from '../src/ui-logic/caseScreen';
import { buildRecordings } from '../src/recording/group';
import { useCrops, usePlayer, useRetained } from '../src/recording/hooks';
import {
  addCrop, clock, CROP_NAME_MAX, cropRangeText, cropTitle, nudgeCrop, removeCrop, renameCrop, setCropItem, sortCrops, type Crop,
  type Marking,
} from '../src/recording/timeline';
import { deliveryItems, trackDelivery } from '../src/thread/model';
import {
  canCrop, cropListLine, DISCARD_CONFIRM, NO_PLAYER_TEXT, positionText, recordingTitle, SAVE_NOTE, saveButton, savedSnack,
} from '../src/ui-logic/recording';
import { colors, radius, s, space, tones, typo } from '../src/theme';
import { playerParts } from '../src/ui/recording/RecordingBubble';
import { PlayButton, TimelineBar } from '../src/ui/recording/PlayerBits';
import { MomentFrame, VideoPicture } from '../src/ui/recording/VideoPicture';
import type { PlayerPart } from '../src/recording/player';
import { END_INSET_MS } from '../src/recording/stills';
import { useOffline } from '../src/ui/OutboxProvider';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  BottomBar, Button, Card, EmptyState, IconButton, KeyboardAwareScreen, PressableScale, SectionLabel, haptic, useConfirm, useSnackbar,
} from '../src/ui/ux';

const OWNER = 'crop';
const SKIP_MS = 10_000;

export default function CropScreen() {
  const { caseId, recordingId } = useLocalSearchParams<{ caseId: string; recordingId: string }>();
  const router = useRouter();
  const confirm = useConfirm();
  const snackbar = useSnackbar();
  const { snapshot: outboxSnap, delivery, cache } = useOffline();
  const { queue, snapshot: cropSnap } = useCrops();
  const { paths } = useRetained();
  const { player, snapshot: play } = usePlayer();
  const { height: screenH } = useWindowDimensions();

  // what the case screen last saved for this case (works offline)
  const [files, setFiles] = useState<ThreadFiles | null>(null);
  const [checklist, setChecklist] = useState<ChecklistRow[]>([]);
  const [tasks, setTasks] = useState<TaskDetails[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!cache || !caseId) return;
    let live = true;
    void Promise.all([cache.getFiles(caseId), cache.getChecklist(caseId), cache.getTasks(caseId)]).then(([f, c, t]) => {
      if (!live) return;
      setFiles(f?.data ?? { files: [], staff_last_read_at: null });
      setChecklist(c?.data ?? []);
      setTasks(t?.data ?? null);
      setLoaded(true);
    }, () => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [cache, caseId]);

  const tracked = useMemo(() => trackDelivery(delivery, outboxSnap.items, new Set()), [delivery, outboxSnap.items]);
  const view = useMemo(() => {
    if (!caseId || !recordingId) return null;
    return buildRecordings({
      files: files?.files ?? [], outbox: deliveryItems(tracked, caseId), states: files?.recordings ?? [],
      saves: cropSnap.saves.filter((c) => c.recording_id === recordingId), retained: paths,
    }).get(recordingId) ?? null;
  }, [files, tracked, caseId, recordingId, cropSnap.saves, paths]);

  const openTasks = useMemo(() => new Set((tasks ?? []).filter((t) => t.status === 'pending' || t.status === 'in_progress').map((t) => t.id)), [tasks]);
  // tasks not cached yet: the server decides (task_closed) rather than the phone refusing
  const allowed = view ? (tasks === null ? !view.final : canCrop(view, openTasks)) : false;
  const recTaskId = view?.task_id ?? null;
  const items = useMemo(
    () => checklist.filter((r) => recTaskId !== null && r.task_id === recTaskId).map((r) => ({ id: r.checklist_item_id, text: r.description })),
    [checklist, recTaskId],
  );
  const itemIds = useMemo(() => (items.length > 0 ? new Set(items.map((i) => i.id)) : null), [items]);

  // the list being edited starts from what is saved (phone or server), once
  const saved = view?.crops ?? null;
  const [crops, setCrops] = useState<Crop[] | null>(null);
  if (crops === null && view) setCrops(sortCrops(saved ?? []));
  const list = crops ?? [];
  const dirty = crops !== null && !sameList(list, saved ?? []);
  const [marking, setMarking] = useState<Marking | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);

  const total = view?.total_ms ?? 0;
  const mine = play.owner === OWNER;
  const position = mine ? play.position_ms : cursor;

  // leaving stops playback; unsaved crops are confirmed first
  useEffect(() => () => { player?.stop(OWNER); }, [player]);
  const leaving = useRef(false);
  const leave = useCallback(() => {
    if (!dirty || leaving.current) { router.back(); return; }
    void confirm({ title: DISCARD_CONFIRM.title, body: DISCARD_CONFIRM.body, confirmLabel: DISCARD_CONFIRM.confirm, cancelLabel: DISCARD_CONFIRM.cancel, tone: 'warning' })
      .then((ok) => { if (ok) { leaving.current = true; router.back(); } });
  }, [dirty, confirm, router]);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { leave(); return true; });
    return () => sub.remove();
  }, [leave]);
  const header = (
    <View style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.xs, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Stack.Screen options={{ headerShown: false }} />
      <IconButton name="back" accessibilityLabel="Back" onPress={leave} />
      <Text style={[typo.cardTitle, { flex: 1 }]}>Crop recording</Text>
    </View>
  );

  if (!loaded) return <SafeAreaView style={s.screen} edges={['top']}>{header}</SafeAreaView>;
  if (!view) {
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        {header}
        <EmptyState icon="alert" title="Recording not on this phone" body="Open the case again while online, then try again." actionLabel="Back" onAction={() => router.back()} />
      </SafeAreaView>
    );
  }
  if (!allowed) {
    const why = view.final ? 'The crops of this recording are final.' : 'The task is done, so this recording can no longer be cropped.';
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        {header}
        <EmptyState icon="check" title="Cannot crop now" body={why} actionLabel="Back" onAction={() => router.back()} />
      </SafeAreaView>
    );
  }

  const parts = playerParts(view);
  const video = view.kind === 'video';
  const togglePlay = () => {
    if (!player) return;
    if (mine && play.playing) { player.pause(); setCursor(play.position_ms); return; }
    if (mine && play.range === null) void player.resume();
    else void player.play(OWNER, parts, position >= total - 50 ? 0 : position, null);
  };
  const seek = (ms: number) => {
    const t = Math.max(0, Math.min(total, Math.round(ms)));
    setCursor(t);
    if (mine) void player?.seek(t);
  };
  const startHere = () => {
    setProblem(null);
    setMarking({ start_ms: Math.round(position) });
    haptic.selection();
  };
  const endHere = () => {
    if (!marking) return;
    const r = addCrop(list, marking, position, total, view.checklist_item_id);
    if (!r.ok) { setProblem(r.text); haptic.warning(); return; }
    setCrops(r.crops);
    setMarking(null);
    setProblem(null);
    setOpen(null);
    haptic.success();
  };
  const nudge = (i: number, edge: 'start' | 'end', delta: number) => {
    const r = nudgeCrop(list, i, edge, delta, total);
    if (!r.ok) { setProblem(r.text); return; }
    setProblem(null);
    setCrops(r.crops);
    seek(edge === 'start' ? r.crops[i]!.start_ms : Math.max(r.crops[i]!.start_ms, r.crops[i]!.end_ms - 3_000));
  };
  const playCrop = (c: Crop) => {
    if (!player) return;
    if (mine && play.playing && play.range?.start_ms === c.start_ms && play.range?.end_ms === c.end_ms) { player.pause(); return; }
    void player.play(OWNER, parts, c.start_ms, c.end_ms);
  };

  const btn = saveButton(list, saved, total, itemIds);
  const waitingForParts = !view.complete;
  const save = async () => {
    if (!queue || !caseId || !view.task_id || !btn.enabled) return;
    const r = await queue.add({ case_id: caseId, task_id: view.task_id, recording_id: view.id, crops: list, total_ms: total, item_ids: itemIds });
    if (!r.ok) { setProblem(r.error); haptic.warning(); return; }
    player?.stop(OWNER);
    leaving.current = true;
    snackbar.show({ message: savedSnack(outboxSnap.online, r.save.state === 'waiting'), kind: 'success' });
    router.back();
  };

  const footer = (
    <View>
      <View style={{ paddingHorizontal: space.gutter, paddingTop: space.sm, gap: space.xs, backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.border }}>
        {problem || btn.problem ? (
          <Text style={[typo.secondary, { color: tones.late.fg }]} accessibilityLiveRegion="polite">{problem ?? btn.problem}</Text>
        ) : null}
        {waitingForParts ? <Text style={[typo.secondary, { color: tones.needs.fg }]}>Some parts are not on this phone yet. Save waits for them.</Text> : null}
        <Text style={typo.secondary}>{SAVE_NOTE}</Text>
      </View>
      <BottomBar style={{ borderTopWidth: 0 }}>
        <Button label={btn.label} onPress={() => void save()} disabled={!btn.enabled || waitingForParts || !queue} haptic={false} />
      </BottomBar>
    </View>
  );

  return (
    <KeyboardAwareScreen footer={footer} scroll={false} edges={['top', 'bottom']}>
      {header}
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space.gutter, gap: space.lg }}>

      {/* player */}
      <Card style={{ gap: space.md }}>
        {video ? (
          <VideoPicture
            parts={parts} owner={OWNER} positionMs={position} stills="always" height={Math.round(Math.min(screenH * 0.32, 280))}
            poster={view.parts[0]?.file ?? null} online={outboxSnap.online} label={`Video at ${clock(position)}`}
          />
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <Text style={typo.secondary}>{recordingTitle(view)}</Text>
          <Text style={[typo.screenTitle, { fontVariant: ['tabular-nums'] }]} accessibilityLabel={`At ${clock(position)} of ${clock(total)}`}>
            {positionText(position, total)}
          </Text>
        </View>
        <TimelineBar
          total={total} crops={list} selected={open} position={position} height={16} onSeek={seek}
          marking={marking ? { start_ms: marking.start_ms, end_ms: position } : null}
        />
        {player ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xl }}>
            <Button label="−10 s" variant="quiet" onPress={() => seek(position - SKIP_MS)} accessibilityLabel="Back 10 seconds" />
            <PlayButton size={64} playing={mine && play.playing} loading={mine && play.loading} onPress={togglePlay} label={mine && play.playing ? 'Pause' : 'Play'} />
            <Button label="+10 s" variant="quiet" onPress={() => seek(position + SKIP_MS)} accessibilityLabel="Forward 10 seconds" />
          </View>
        ) : (
          <Text style={[typo.secondary, { color: tones.needs.fg }]}>{NO_PLAYER_TEXT}</Text>
        )}
        {mine && play.problem ? <Text style={[typo.secondary, { color: tones.late.fg }]}>{play.problem}</Text> : null}
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <Button
            label={marking ? `Start ${clock(marking.start_ms)}` : 'Start here'} variant="secondary" flex onPress={startHere}
            accessibilityHint="Marks where the part to keep begins"
          />
          <Button label="End here" variant={marking ? 'primary' : 'secondary'} flex onPress={endHere} disabled={!marking} accessibilityHint="Closes the crop at the playhead" />
        </View>
      </Card>

      {/* crops */}
      <View>
        <SectionLabel>Crops</SectionLabel>
        <Text style={[typo.secondary, { marginBottom: space.sm }]}>{cropListLine(list, total)}</Text>
        {list.length === 0 ? (
          <Text style={typo.meta}>Play, tap Start here where the part to keep begins, then End here.</Text>
        ) : null}
        <View style={{ gap: space.sm }}>
          {list.map((c, i) => (
            <CropRow
              key={`${i}-${c.start_ms}`} crop={c} index={i} open={open === i} items={items}
              playing={mine && play.playing && play.range?.start_ms === c.start_ms && play.range?.end_ms === c.end_ms}
              onToggle={() => { setOpen(open === i ? null : i); seek(c.start_ms); }}
              onNudge={(edge, d) => nudge(i, edge, d)}
              onRename={(name) => setCrops(renameCrop(list, i, name))}
              onItem={(id) => setCrops(setCropItem(list, i, id))}
              onPlay={() => playCrop(c)}
              onRemove={() => { setCrops(removeCrop(list, i)); setOpen(null); }}
              canPlay={!!player}
              frames={video ? parts : null}
            />
          ))}
        </View>
      </View>
      </ScrollView>
    </KeyboardAwareScreen>
  );
}

function sameList(a: readonly Crop[], b: readonly Crop[]): boolean {
  return JSON.stringify(sortCrops(a)) === JSON.stringify(sortCrops(b));
}

function CropRow({ crop, index, open, items, playing, canPlay, frames, onToggle, onNudge, onRename, onItem, onPlay, onRemove }: {
  crop: Crop; index: number; open: boolean; items: { id: string; text: string }[]; playing: boolean; canPlay: boolean;
  /** A video recording's parts: the start / end rows show that moment's frame. */
  frames: readonly PlayerPart[] | null;
  onToggle: () => void; onNudge: (edge: 'start' | 'end', delta: number) => void; onRename: (name: string) => void;
  onItem: (id: string | null) => void; onPlay: () => void; onRemove: () => void;
}) {
  return (
    <View style={{ backgroundColor: colors.card, borderRadius: radius.card, borderWidth: 1, borderColor: open ? colors.action : colors.border }}>
      <PressableScale
        onPress={onToggle} scaleTo={1} accessibilityRole="button" accessibilityState={{ expanded: open }}
        accessibilityLabel={`${cropTitle(crop, index)}, ${cropRangeText(crop)}`} accessibilityHint={open ? 'Closes' : 'Change this crop'}
        style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md }}
      >
        <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: colors.actionTint, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={[typo.chip, { color: colors.action }]}>{index + 1}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={typo.bodyStrong} numberOfLines={1}>{cropTitle(crop, index)}</Text>
          <Text style={[typo.meta, { fontVariant: ['tabular-nums'] }]}>{cropRangeText(crop)}</Text>
        </View>
      </PressableScale>
      {open ? (
        <View style={{ paddingHorizontal: space.md, paddingBottom: space.md, gap: space.md }}>
          <TextInput
            value={crop.name ?? ''} onChangeText={onRename} maxLength={CROP_NAME_MAX} placeholder="Name (optional), e.g. Driver statement"
            placeholderTextColor={colors.text3} accessibilityLabel="Crop name" style={s.input} returnKeyType="done"
          />
          <EdgeRow label="Start" ms={crop.start_ms} onMinus={() => onNudge('start', -1_000)} onPlus={() => onNudge('start', 1_000)}
            frame={frames ? <MomentFrame parts={frames} ms={crop.start_ms} label={`First frame of the crop, at ${clock(crop.start_ms)}`} /> : null} />
          <EdgeRow label="End" ms={crop.end_ms} onMinus={() => onNudge('end', -1_000)} onPlus={() => onNudge('end', 1_000)}
            frame={frames ? <MomentFrame parts={frames} ms={Math.max(crop.start_ms, crop.end_ms - END_INSET_MS)} label={`Last frame of the crop, at ${clock(crop.end_ms)}`} /> : null} />
          {items.length > 0 ? (
            <View style={{ gap: space.xs }}>
              <Text style={typo.label}>Checklist item</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                {[{ id: null as string | null, text: 'None' }, ...items].map((it) => {
                  const on = crop.checklist_item_id === it.id;
                  return (
                    <PressableScale
                      key={it.id ?? 'none'} onPress={() => onItem(it.id)} haptic="selection" scaleTo={0.96} hitSlop={6}
                      accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={it.text}
                      style={{
                        minHeight: 40, maxWidth: '100%', paddingHorizontal: space.md, borderRadius: radius.chip, justifyContent: 'center',
                        borderWidth: 1, borderColor: on ? colors.action : colors.border, backgroundColor: on ? colors.actionTint : colors.card,
                      }}
                    >
                      <Text style={[typo.secondary, { color: on ? colors.action : colors.text }]} numberOfLines={1}>{it.text}</Text>
                    </PressableScale>
                  );
                })}
              </View>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', gap: space.md }}>
            {canPlay ? <Button label={playing ? 'Pause' : 'Play crop'} variant="secondary" flex onPress={onPlay} /> : null}
            <Button label="Remove" variant="secondary" tone="danger" flex onPress={onRemove} accessibilityLabel={`Remove ${cropTitle(crop, index)}`} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function EdgeRow({ label, ms, onMinus, onPlus, frame }: { label: string; ms: number; onMinus: () => void; onPlus: () => void; frame?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
      {frame}
      <Text style={[typo.body, { flex: 1 }]}>
        {label} <Text style={[typo.bodyStrong, { fontVariant: ['tabular-nums'] }]}>{clock(ms)}</Text>
      </Text>
      <Button label="−1 s" variant="secondary" small onPress={onMinus} accessibilityLabel={`${label} 1 second earlier`} />
      <Button label="+1 s" variant="secondary" small onPress={onPlus} accessibilityLabel={`${label} 1 second later`} />
    </View>
  );
}
