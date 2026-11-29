import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, FlatList, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fetchCaseList, fetchOpenTasks } from '../src/cache/fetch';
import { splitCases, type CaseRow, type CaseTab } from '../src/lib/cases';
import { fetchTaskInfo } from '../src/lib/caseTasks';
import { relativeTime } from '../src/lib/time';
import { applyLocalReads } from '../src/thread/model';
import { colors, s } from '../src/theme';
import { caseCardView, emptyListView, offlineBannerText, taskByCase, waitingByCase, type TaskInfo } from '../src/ui-logic/caseCards';
import { caseListMenuItems, type CaseListMenuKey } from '../src/ui-logic/caseListMenu';
import { outboxMenuLabel } from '../src/ui-logic/offline';
import { signOutWarning } from '../src/ui-logic/outboxRows';
import { Banner, Sheet } from '../src/ui/components';
import { useShareInbox } from '../src/ui/ShareIntake';
import { inboxBanner } from '../src/share/intent';
import { useOffline } from '../src/ui/OutboxProvider';
import { StatusStack } from '../src/ui/StatusStack';
import { EmptyState, PressableScale, SkeletonList, ThemedRefreshControl, useConfirm, useRefresh, useSnackbar } from '../src/ui/ux';

export default function Cases() {
  const router = useRouter();
  const confirm = useConfirm();
  const snackbar = useSnackbar();
  const { snapshot, requestSignOut, rememberNames, cache, applyOpenTasks, now } = useOffline();
  const outboxLabel = outboxMenuLabel(snapshot.items);
  const shareLabel = inboxBanner(useShareInbox());
  const [rows, setRows] = useState<CaseRow[]>([]);
  const [tab, setTab] = useState<CaseTab>('open');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  // gap 9: threads read on this phone (also offline) show no badge for what was already on screen
  const [reads, setReads] = useState<Record<string, string>>({});
  const menuItems = caseListMenuItems(snapshot.items);
  const [fade] = useState(() => new Animated.Value(1));

  const pending = snapshot.items.filter((i) => i.state === 'queued' || i.state === 'uploading' || i.state === 'held');
  const pendingFiles = pending.reduce((n, i) => n + (i.files.length || 1), 0);

  // ⋮ menu: Outbox, Sign out. With files still on the phone the warning comes first (D43), then the unchanged check.
  const onMenu = async (key: CaseListMenuKey) => {
    setMenuOpen(false);
    if (key === 'outbox') { router.push('/outbox'); return; }
    if (pendingFiles > 0) {
      const w = signOutWarning(pendingFiles);
      if (await confirm({ title: w.title, body: w.body, confirmLabel: 'Open Outbox', cancelLabel: 'Stay signed in', tone: 'warning' })) router.push('/outbox');
    } else void requestSignOut();
  };

  const names = useCallback((list: CaseRow[]) => rememberNames(Object.fromEntries(list.map((r) => [r.case_id, { case_ref: r.case_ref, title: r.title }]))), [rememberNames]);

  // cache first: the stored list shows at once (and offline), then the refresh replaces it
  const shown = useRef(false);
  useEffect(() => {
    if (!cache || shown.current) return;
    shown.current = true;
    void cache.getList().then((c) => {
      if (!c) return;
      setRows((cur) => (cur.length > 0 ? cur : c.data));
      setSyncedAt((cur) => cur ?? c.synced_at);
      setLoaded(true);
      names(c.data);
    });
  }, [cache, names]);

  const load = useCallback(async () => {
    if (cache) void cache.getReads().then(setReads, () => {});
    const list = await fetchCaseList();
    if (!list) setError((e) => e ?? 'Could not load your cases. Pull down to try again.');
    else {
      setError(null);
      setRows(list);
      setSyncedAt(new Date().toISOString());
      names(list);
      void cache?.putList(list);
      const [open, info] = await Promise.all([fetchOpenTasks(), fetchTaskInfo()]);
      if (info) setTasks(info);
      if (open) void applyOpenTasks(open);
    }
    setLoaded(true);
    return !!list;
  }, [names, cache, applyOpenTasks]);

  const refresh = useRefresh(async () => {
    const ok = await load();
    if (!ok) snackbar.show({ message: 'Could not refresh. Check the signal.', kind: 'error', action: { label: 'Retry', onPress: () => void load() } });
  });
  const refreshing = refresh.refreshing;

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const split = splitCases(applyLocalReads(rows, reads));
  const list = split[tab];
  const taskMap = useMemo(() => taskByCase(tasks), [tasks]);
  const waiting = useMemo(() => waitingByCase(snapshot.items), [snapshot.items]);

  function switchTab(t: CaseTab) {
    if (t === tab) return;
    Animated.timing(fade, { toValue: 0, duration: 90, useNativeDriver: true }).start(() => {
      setTab(t);
      Animated.timing(fade, { toValue: 1, duration: 160, useNativeDriver: true }).start();
    });
    AccessibilityInfo.announceForAccessibility(t === 'open' ? 'Open cases' : 'Completed cases');
  }

  const empty = emptyListView(tab, split[tab === 'open' ? 'completed' : 'open'].length);
  const showSkeleton = !loaded && rows.length === 0;

  return (
    <SafeAreaView style={s.screen} edges={['bottom']}>
      <Stack.Screen options={{
        headerRight: () => (
          <Pressable onPress={() => setMenuOpen(true)} accessibilityRole="button" accessibilityLabel="Menu" hitSlop={4} style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: 28, color: colors.text }}>⋮</Text>
          </Pressable>
        ),
      }} />
      {!snapshot.online ? <Banner text={offlineBannerText(syncedAt ? `updated ${relativeTime(syncedAt, now)}` : null)} /> : null}
      <StatusStack storage />
      {shareLabel ? (
        <Pressable onPress={() => router.push('/share')} accessibilityRole="button" style={{ minHeight: 56, justifyContent: 'center', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: '#fff3d6' }}>
          <Text style={[s.text, { fontWeight: '600' }]}>{shareLabel}</Text>
        </Pressable>
      ) : null}
      {outboxLabel ? (
        <Pressable onPress={() => router.push('/outbox')} accessibilityRole="button" style={{ minHeight: 56, justifyContent: 'center', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card }}>
          <Text style={[s.text, { fontWeight: '600' }]}>{outboxLabel}</Text>
        </Pressable>
      ) : null}
      <View style={{ flexDirection: 'row', padding: 16, gap: 12 }} accessibilityRole="tablist">
        {(['open', 'completed'] as const).map((t) => (
          <PressableScale
            key={t} onPress={() => switchTab(t)} accessibilityRole="tab" accessibilityState={{ selected: tab === t }}
            style={{
              minHeight: 56, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
              backgroundColor: tab === t ? colors.primary : colors.card, borderWidth: 1, borderColor: colors.border,
            }}
          >
            <Text style={{ fontSize: 18, fontWeight: '700', color: tab === t ? colors.onPrimary : colors.text }}>
              {t === 'open' ? 'Open' : 'Completed'} ({split[t].length})
            </Text>
          </PressableScale>
        ))}
      </View>
      {error && rows.length === 0 ? <Text style={[s.error, { marginHorizontal: 16 }]} accessibilityRole="alert">{error}</Text> : null}
      <Animated.View style={{ flex: 1, opacity: fade }}>
        {showSkeleton ? (
          <SkeletonList count={4} />
        ) : (
          <FlatList
            data={list}
            keyExtractor={(r) => r.case_id}
            contentContainerStyle={{ paddingBottom: 24 }}
            refreshControl={<ThemedRefreshControl {...refresh} />}
            ListEmptyComponent={
              <EmptyState title={refreshing ? 'Checking for cases…' : empty.title} body={refreshing ? undefined : empty.body} actionLabel={refreshing ? undefined : empty.action ?? undefined} onAction={() => switchTab(tab === 'open' ? 'completed' : 'open')} />
            }
            renderItem={({ item }) => {
              const v = caseCardView(item, taskMap[item.case_id], waiting[item.case_id] ?? 0, now, tab === 'completed');
              return (
                <PressableScale
                  style={s.card} accessibilityRole="button" accessibilityLabel={v.a11y}
                  onPress={() => router.push({ pathname: '/case/[id]', params: { id: item.case_id } })}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Text style={[s.text, { fontWeight: '700', flex: 1 }]} numberOfLines={1}>{v.heading}</Text>
                    {v.unread > 0 ? (
                      <View style={{ backgroundColor: colors.badge, borderRadius: 14, minWidth: 28, height: 28, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 }}>
                        <Text style={{ color: '#fff', fontWeight: '700' }}>{v.unread}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={s.muted}>{v.sub}</Text>
                  {v.taskTitle ? <Text style={[s.text, { marginTop: 4 }]} numberOfLines={1}>{v.taskTitle}</Text> : null}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                    {v.dueText ? (
                      <View style={{ borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: v.overdue ? '#fde7e5' : '#eef1f5' }}>
                        <Text style={{ fontSize: 15, fontWeight: '700', color: v.overdue ? colors.error : colors.text }}>{v.dueText}</Text>
                      </View>
                    ) : null}
                    {v.waitingText ? (
                      <View style={{ borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: '#fff3d6' }}>
                        <Text style={{ fontSize: 15, fontWeight: '600', color: '#4a3500' }}>🕓 {v.waitingText}</Text>
                      </View>
                    ) : null}
                  </View>
                  {item.last_message_preview ? <Text style={[s.text, { marginTop: 8 }]} numberOfLines={2}>{item.last_message_preview}</Text> : null}
                  <Text style={s.muted}>{relativeTime(item.last_message_at)}</Text>
                </PressableScale>
              );
            }}
          />
        )}
      </Animated.View>
      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)}>
        {menuItems.map((m, i) => (
          <Pressable
            key={m.key} onPress={() => void onMenu(m.key)} accessibilityRole="button"
            style={{ minHeight: 56, justifyContent: 'center', ...(i > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : {}) }}
          >
            <Text style={[s.text, { fontWeight: '600', color: m.key === 'sign_out' ? colors.error : colors.text }]}>{m.label}</Text>
          </Pressable>
        ))}
      </Sheet>
    </SafeAreaView>
  );
}
