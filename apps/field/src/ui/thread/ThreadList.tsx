// The thread's message list: inverted and virtualised (newest at the bottom), day separators (Today / Yesterday /
// dd/mm/yyyy), new rows fade in once, own sends and the latest stay in view, "Jump to latest" when scrolled up,
// pull to refresh and a skeleton while nothing is loaded yet. Logic: src/thread/days.ts, src/thread/scroll.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { FlatList, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { withDaySeparators, type DayEntry } from '../../thread/days';
import type { ThreadFile, ThreadRow } from '../../thread/model';
import { isAwayFromLatest, jumpLabel, unseenCount } from '../../thread/scroll';
import { colors, s } from '../../theme';
import { Bubble } from './Bubble';
import { RecordingBubble } from '../recording/RecordingBubble';
import type { RecordingView } from '../../recording/group';
import { EnterItem, PressableScale, Skeleton, ThemedRefreshControl, useNewKeys } from '../ux';

/** D86: what the recording bubbles may do (src/ui/recording/RecordingBubble). */
export interface RecordingActions {
  canCrop: (view: RecordingView) => boolean;
  onCrop: (view: RecordingView) => void;
  /** Long-press "Delete recording"; null when it cannot be offered for this recording. */
  deletable: (view: RecordingView) => boolean;
  onDelete: (view: RecordingView) => void;
}

type Entry = DayEntry<ThreadRow>;

export function ThreadList({
  caseId, rows, now, width, online, lastOwnKey, loading, refreshing, onRefresh, onOpenImage, onOpenFile, onPending, onRetry, footer, recording,
}: {
  recording?: RecordingActions;
  /** D80: a quiet row below the newest message ("Deleted by me · 2"), scrolling with the thread. */
  footer?: ReactElement | null;
  caseId: string;
  /** display order, oldest first */
  rows: readonly ThreadRow[];
  now: Date;
  width: number;
  online: boolean;
  lastOwnKey: string | null;
  /** nothing from the cache or the server yet */
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenImage: (row: ThreadRow, index: number) => void;
  onOpenFile: (row: ThreadRow, file: ThreadFile) => void;
  onPending: (clientMessageId: string) => void;
  onRetry: () => void;
}) {
  const list = useRef<FlatList<Entry>>(null);
  const entries = useMemo(() => withDaySeparators(rows, now).reverse(), [rows, now]);

  // rows that arrive after the first load fade in; what the cache / first fetch shows does not (reset when loaded)
  const isNew = useNewKeys(rows.map((r) => r.key), loading ? null : caseId);

  // own send: always bring the latest into view (the bubble appears at the bottom at once)
  const prevKeys = useRef<Set<string> | null>(null);
  useEffect(() => {
    const prev = prevKeys.current;
    prevKeys.current = new Set(rows.map((r) => r.key));
    if (prev && rows.some((r) => r.mine && !prev.has(r.key))) list.current?.scrollToOffset({ offset: 0, animated: true });
  }, [rows]);

  const [away, setAway] = useState(false);
  const awayRef = useRef(false);
  const [seenAtAway, setSeenAtAway] = useState<ReadonlySet<string>>(new Set());
  const viewport = useRef(0);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const isAway = isAwayFromLatest(e.nativeEvent.contentOffset.y, viewport.current || e.nativeEvent.layoutMeasurement.height);
    if (isAway === awayRef.current) return;
    awayRef.current = isAway;
    if (isAway) setSeenAtAway(new Set(prevKeys.current ?? []));
    setAway(isAway);
  }, []);

  const unseen = away ? unseenCount(seenAtAway, rows) : 0;

  const jump = useCallback(() => { list.current?.scrollToOffset({ offset: 0, animated: true }); }, []);

  const renderItem = useCallback(({ item }: { item: Entry }) => {
    if (item.type === 'day') {
      return (
        <View style={{ alignItems: 'center', marginTop: 16, marginBottom: 4 }} accessibilityRole="header">
          <Text style={{ fontSize: 13, lineHeight: 16, fontWeight: '600', color: colors.text3, backgroundColor: colors.track, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 8, overflow: 'hidden' }}>
            {item.label}
          </Text>
        </View>
      );
    }
    const animate = isNew(item.key);
    const view = item.row.recording;
    if (view) {
      return (
        <EnterItem animate={animate}>
          <RecordingBubble
            row={item.row} view={view} now={now} online={online} onRetry={onRetry}
            showLabel={!item.row.fromServer || item.row.key === lastOwnKey}
            canCrop={recording?.canCrop(view) ?? false} onCrop={(v) => recording?.onCrop(v)}
            onLongPress={recording?.deletable(view) ? (v) => recording.onDelete(v) : undefined}
          />
        </EnterItem>
      );
    }
    return (
      <EnterItem animate={animate}>
        <Bubble
          row={item.row} width={width} online={online} now={now} onOpenImage={onOpenImage} onOpenFile={onOpenFile} onPending={onPending}
          onRetry={onRetry} showLabel={!item.row.fromServer || item.row.key === lastOwnKey}
        />
      </EnterItem>
    );
  }, [width, online, now, onOpenImage, onOpenFile, onPending, onRetry, lastOwnKey, isNew, recording]);

  const refresh = <ThemedRefreshControl refreshing={refreshing} onRefresh={onRefresh} />;

  if (rows.length === 0) {
    if (loading) return <ThreadSkeleton />;
    return (
      <FlatList
        data={[] as Entry[]} renderItem={renderItem} refreshControl={refresh} contentContainerStyle={{ flexGrow: 1 }}
        ListEmptyComponent={
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
            <Text style={[s.text, { fontWeight: '600', textAlign: 'center' }]}>No messages yet</Text>
            <Text style={[s.muted, { textAlign: 'center', marginTop: 6 }]}>Write to the office below.</Text>
          </View>
        }
        ListFooterComponent={footer ?? undefined}
      />
    );
  }

  return (
    <View style={{ flex: 1 }} onLayout={(e) => { viewport.current = e.nativeEvent.layout.height; }}>
      <FlatList
        ref={list}
        data={entries}
        inverted
        keyExtractor={(e) => e.key}
        renderItem={renderItem}
        // long threads: only rows near the screen are mounted; thumbnails decode at tile size
        initialNumToRender={10} maxToRenderPerBatch={6} windowSize={7} removeClippedSubviews
        contentContainerStyle={{ paddingVertical: 8 }}
        // inverted: the header sits below the newest message
        ListHeaderComponent={footer ?? undefined}
        onScroll={onScroll} scrollEventThrottle={100}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        refreshControl={refresh}
      />
      {away ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 12, alignItems: 'center' }}>
          <EnterItem animate>
            <PressableScale
              onPress={jump} haptic="light" accessibilityRole="button" accessibilityLabel={jumpLabel(unseen)}
              style={{
                minHeight: 48, paddingHorizontal: 18, borderRadius: 24, flexDirection: 'row', alignItems: 'center', gap: 8,
                backgroundColor: unseen > 0 ? colors.primary : colors.card, borderWidth: 1, borderColor: unseen > 0 ? colors.primary : colors.border, elevation: 4,
              }}
            >
              <Text style={{ fontSize: 18, color: unseen > 0 ? colors.onPrimary : colors.text }}>↓</Text>
              <Text style={{ fontSize: 16, fontWeight: '700', color: unseen > 0 ? colors.onPrimary : colors.text }}>{jumpLabel(unseen)}</Text>
            </PressableScale>
          </EnterItem>
        </View>
      ) : null}
    </View>
  );
}

/** Grey bubbles while the thread loads for the first time. */
function ThreadSkeleton() {
  const shapes: { mine: boolean; w: `${number}%`; h: number }[] = [
    { mine: false, w: '62%', h: 56 }, { mine: true, w: '70%', h: 150 }, { mine: false, w: '48%', h: 44 }, { mine: true, w: '56%', h: 64 },
  ];
  return (
    <View style={{ flex: 1, justifyContent: 'flex-end', paddingVertical: 8 }} accessibilityLabel="Loading messages" accessibilityRole="progressbar">
      {shapes.map((x, i) => (
        <Skeleton key={i} width={x.w} height={x.h} style={{ alignSelf: x.mine ? 'flex-end' : 'flex-start', marginHorizontal: 12, marginTop: 8 }} />
      ))}
    </View>
  );
}
